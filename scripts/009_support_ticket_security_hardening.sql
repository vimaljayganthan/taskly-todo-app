-- ==============================================================================
-- Taskly - Forward-Only Database Migration: Support Ticket Security Hardening
-- File: scripts/009_support_ticket_security_hardening.sql
-- ==============================================================================
-- Target: Supabase PostgreSQL (PostgreSQL 15+)
-- Predecessors:
--   - scripts/007_customer_support_tickets_schema.sql (preserved unmodified)
--   - scripts/008_push_notifications_schema.sql
--
-- Security Remediations:
--   1. Enforces fail-closed JWT caller authorization in create_support_ticket_atomic
--      and add_support_ticket_message_atomic (requires authenticated JWT or explicit
--      service_role; rejects NULL auth.uid() or unknown roles).
--   2. Verifies supplied p_user_email against the authenticated JWT email claim
--      (auth.jwt() ->> 'email') AND auth.users.email, deriving stored identity
--      from verified JWT identity rather than untrusted user input alone.
--   3. Introduces public.escape_html_text(TEXT) to escape &, <, >, ", and '
--      across user_email, subject, ticket_code, and body before inserting into
--      public.support_email_outbox.body_html (prevents stored XSS & email HTML
--      injection).
--   4. Validates all inputs with strict length limits, control-character / CRLF
--      header-injection rejection, enum allowlists, idempotency hash checks,
--      JSONB object/size caps, and safe VARCHAR(255) email subject clamping.
--
-- Notice:
--   DO NOT EXECUTE AGAINST PRODUCTION WITHOUT EXPLICIT SEPARATE AUTHORIZATION.
--   This migration is forward-only, idempotent, and transaction-wrapped.
-- ==============================================================================

BEGIN;

-- ============================================================================
-- 0. Fail-Closed Prerequisite Guard (Requires Migration 007 Base Schema)
-- ============================================================================
-- Prevents accidental execution on environments where Migration 007 has not
-- been applied (which would otherwise create SECURITY DEFINER RPCs pointing
-- at non-existent tables).

DO $$
DECLARE
    v_missing_tables TEXT;
BEGIN
    SELECT string_agg(t.name, ', ')
    INTO v_missing_tables
    FROM (
        VALUES
            ('support_tickets'),
            ('support_ticket_messages'),
            ('support_ticket_routing'),
            ('support_ticket_events'),
            ('support_security_incidents'),
            ('support_email_outbox'),
            ('support_ticket_idempotency'),
            ('support_message_idempotency')
    ) AS t(name)
    WHERE to_regclass('public.' || t.name) IS NULL;

    IF v_missing_tables IS NOT NULL THEN
        RAISE EXCEPTION 'PREFLIGHT ABORT: Migration 007 prerequisite table(s) missing in public schema (%). Apply scripts/007_customer_support_tickets_schema.sql (only if support ticketing is enabled) before applying Migration 009.', v_missing_tables
            USING ERRCODE = '42P01';
    END IF;
END;
$$;

-- ============================================================================
-- 1. HTML Escaping Helper (Safe against XSS & Email HTML Injection)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.escape_html_text(p_input TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
    SELECT replace(
        replace(
            replace(
                replace(
                    replace(COALESCE(p_input, ''), '&', '&amp;'),
                    '<', '&lt;'
                ),
                '>', '&gt;'
            ),
            '"', '&quot;'
        ),
        '''', '&#39;'
    );
$$;

REVOKE ALL ON FUNCTION public.escape_html_text(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.escape_html_text(TEXT) TO authenticated, service_role;

-- ============================================================================
-- 2. Hardened Procedure 1: Create Support Ticket Atomic
--    Preserves exact 9-argument signature and return projection from Migration 007
-- ============================================================================

CREATE OR REPLACE FUNCTION public.create_support_ticket_atomic(
    p_user_id UUID,
    p_user_email VARCHAR,
    p_subject VARCHAR,
    p_body TEXT,
    p_priority VARCHAR DEFAULT 'normal',
    p_category VARCHAR DEFAULT 'general',
    p_idempotency_key VARCHAR DEFAULT NULL,
    p_request_hash VARCHAR DEFAULT NULL,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_caller_role TEXT;
    v_jwt_uid UUID;
    v_jwt_email TEXT;
    v_auth_user_email TEXT;
    v_effective_user_id UUID;
    v_effective_email VARCHAR(255);
    v_supplied_email TEXT;
    v_subject VARCHAR(255);
    v_body TEXT;
    v_idempotency_key VARCHAR(128);
    v_request_hash VARCHAR(64);
    v_ticket_id UUID;
    v_message_id UUID;
    v_ticket_code VARCHAR(32);
    v_routing_token VARCHAR(64);
    v_existing_idemp RECORD;
    v_existing_ticket RECORD;
    v_priority VARCHAR(16);
    v_category VARCHAR(32);
    v_metadata JSONB;
    v_escaped_code TEXT;
    v_escaped_email TEXT;
    v_escaped_subject TEXT;
    v_escaped_body TEXT;
    v_outbox_subject VARCHAR(255);
    v_result JSONB;
BEGIN
    -- 1. Fail-Closed Caller Authorization Using Authenticated JWT Identity
    v_caller_role := COALESCE(auth.role(), '');
    v_supplied_email := lower(trim(COALESCE(p_user_email, '')));

    IF v_caller_role = 'service_role' THEN
        IF p_user_id IS NULL THEN
            RAISE EXCEPTION 'Invalid user credentials: user_id is required' USING ERRCODE = '22023';
        END IF;
        v_effective_user_id := p_user_id;
    ELSIF v_caller_role = 'authenticated' THEN
        v_jwt_uid := auth.uid();
        IF v_jwt_uid IS NULL THEN
            RAISE EXCEPTION 'Authentication required: missing JWT subject claim' USING ERRCODE = '42501';
        END IF;

        IF p_user_id IS NULL OR v_jwt_uid <> p_user_id THEN
            RAISE EXCEPTION 'Caller identity mismatch: cannot create ticket for another user' USING ERRCODE = '42501';
        END IF;

        v_jwt_email := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
        IF v_jwt_email = '' THEN
            RAISE EXCEPTION 'Authentication required: missing JWT email claim' USING ERRCODE = '42501';
        END IF;

        IF v_supplied_email = '' OR v_supplied_email <> v_jwt_email THEN
            RAISE EXCEPTION 'Caller email mismatch: supplied email does not match authenticated JWT identity' USING ERRCODE = '42501';
        END IF;

        v_effective_user_id := v_jwt_uid;
    ELSE
        RAISE EXCEPTION 'Authentication required: unauthorized caller role' USING ERRCODE = '42501';
    END IF;

    -- 2. Validate Email Format, Length, Control Characters & Cross-Check auth.users
    IF p_user_email IS NULL OR p_user_email ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'Invalid email address: control characters are not permitted' USING ERRCODE = '22023';
    END IF;

    IF length(v_supplied_email) < 5 OR length(v_supplied_email) > 254
       OR v_supplied_email !~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]{2,}$' THEN
        RAISE EXCEPTION 'Invalid user email format' USING ERRCODE = '22023';
    END IF;

    SELECT lower(trim(COALESCE(u.email, '')))
    INTO v_auth_user_email
    FROM auth.users u
    WHERE u.id = v_effective_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Caller identity invalid: user account does not exist' USING ERRCODE = '42501';
    END IF;

    IF v_auth_user_email <> '' AND v_auth_user_email <> v_supplied_email THEN
        RAISE EXCEPTION 'Caller email mismatch: supplied email does not match account email' USING ERRCODE = '42501';
    END IF;

    -- Always persist the verified identity (JWT email for authenticated callers)
    IF v_caller_role = 'authenticated' THEN
        v_effective_email := v_jwt_email;
    ELSE
        v_effective_email := v_supplied_email;
    END IF;

    -- 3. Strict Input Validation & Length Limits
    IF p_subject IS NULL OR p_subject ~ '[[:cntrl:]]' THEN
        RAISE EXCEPTION 'Subject is required and must not contain control characters or line breaks' USING ERRCODE = '22023';
    END IF;
    v_subject := trim(p_subject);
    IF length(v_subject) = 0 OR length(v_subject) > 200 THEN
        RAISE EXCEPTION 'Subject must be between 1 and 200 characters' USING ERRCODE = '22023';
    END IF;

    IF p_body IS NULL OR p_body ~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]' THEN
        RAISE EXCEPTION 'Message body contains invalid control characters' USING ERRCODE = '22023';
    END IF;
    v_body := trim(p_body);
    IF length(v_body) = 0 OR length(v_body) > 10000 THEN
        RAISE EXCEPTION 'Message body is required and must not exceed 10000 characters' USING ERRCODE = '22023';
    END IF;

    IF p_priority IS NULL OR length(trim(p_priority)) = 0 THEN
        v_priority := 'normal';
    ELSE
        v_priority := lower(trim(p_priority));
        IF v_priority NOT IN ('low', 'normal', 'high', 'urgent') THEN
            RAISE EXCEPTION 'Invalid priority value: must be low, normal, high, or urgent' USING ERRCODE = '22023';
        END IF;
    END IF;

    IF p_category IS NULL OR length(trim(p_category)) = 0 THEN
        v_category := 'general';
    ELSE
        v_category := lower(trim(p_category));
        IF v_category NOT IN ('general', 'bug', 'feedback', 'account', 'billing') THEN
            RAISE EXCEPTION 'Invalid category value: must be general, bug, feedback, account, or billing' USING ERRCODE = '22023';
        END IF;
    END IF;

    v_metadata := COALESCE(p_metadata, '{}'::jsonb);
    IF jsonb_typeof(v_metadata) <> 'object' THEN
        RAISE EXCEPTION 'Metadata must be a JSON object' USING ERRCODE = '22023';
    END IF;
    IF octet_length(v_metadata::text) > 8192 THEN
        RAISE EXCEPTION 'Metadata exceeds maximum allowed size of 8192 bytes' USING ERRCODE = '22023';
    END IF;

    IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
        IF p_idempotency_key ~ '[[:cntrl:]]' THEN
            RAISE EXCEPTION 'Idempotency key must not contain control characters' USING ERRCODE = '22023';
        END IF;
        v_idempotency_key := trim(p_idempotency_key);
        IF length(v_idempotency_key) > 128 THEN
            RAISE EXCEPTION 'Idempotency key must not exceed 128 characters' USING ERRCODE = '22023';
        END IF;
        IF p_request_hash IS NULL OR p_request_hash ~ '[[:cntrl:]]'
           OR length(trim(p_request_hash)) = 0 OR length(trim(p_request_hash)) > 64 THEN
            RAISE EXCEPTION 'Request hash (1-64 characters) is required when idempotency key is provided' USING ERRCODE = '22023';
        END IF;
        v_request_hash := trim(p_request_hash);
    ELSE
        v_idempotency_key := NULL;
        v_request_hash := NULL;
    END IF;

    -- 4. Idempotency Check with Transaction-Scoped Advisory Lock
    IF v_idempotency_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('ticket_idemp:' || v_effective_user_id::text || ':' || v_idempotency_key));

        SELECT * INTO v_existing_idemp
        FROM public.support_ticket_idempotency
        WHERE user_id = v_effective_user_id AND idempotency_key = v_idempotency_key
        FOR UPDATE;

        IF v_existing_idemp.ticket_id IS NOT NULL THEN
            IF v_existing_idemp.request_hash IS DISTINCT FROM v_request_hash THEN
                INSERT INTO public.support_security_incidents (
                    incident_type, severity, target_identifier, details
                ) VALUES (
                    'idempotency_hash_mismatch', 'medium', v_idempotency_key,
                    jsonb_build_object(
                        'user_id', v_effective_user_id,
                        'stored_hash', v_existing_idemp.request_hash,
                        'incoming_hash', v_request_hash
                    )
                );

                SELECT jsonb_build_object(
                    'success', false,
                    'error_code', 'IDEMPOTENCY_MISMATCH',
                    'error_message', 'Idempotency key reuse with mismatched request payload'
                ) INTO v_result;
                RETURN v_result;
            END IF;

            SELECT id, ticket_code, user_id, user_email, subject, status, priority, category, metadata, created_at, last_message_at
            INTO v_existing_ticket
            FROM public.support_tickets
            WHERE id = v_existing_idemp.ticket_id;

            SELECT jsonb_build_object(
                'success', true,
                'is_replay', true,
                'ticket', jsonb_build_object(
                    'id', v_existing_ticket.id,
                    'ticket_code', v_existing_ticket.ticket_code,
                    'user_id', v_existing_ticket.user_id,
                    'user_email', v_existing_ticket.user_email,
                    'subject', v_existing_ticket.subject,
                    'status', v_existing_ticket.status,
                    'priority', v_existing_ticket.priority,
                    'category', v_existing_ticket.category,
                    'metadata', v_existing_ticket.metadata,
                    'created_at', v_existing_ticket.created_at,
                    'last_message_at', v_existing_ticket.last_message_at
                )
            ) INTO v_result;
            RETURN v_result;
        END IF;
    END IF;

    -- 5. Atomic Creation of Ticket, Message, Routing Token, and Event
    v_ticket_id := gen_random_uuid();
    v_ticket_code := 'TK-' || UPPER(substring(replace(gen_random_uuid()::text, '-', '') from 1 for 8));
    v_routing_token := lower(encode(gen_random_bytes(16), 'hex'));

    INSERT INTO public.support_tickets (
        id, ticket_code, user_id, user_email, subject, status, priority, category, metadata, last_message_at, created_at, updated_at
    ) VALUES (
        v_ticket_id, v_ticket_code, v_effective_user_id, v_effective_email, v_subject, 'open', v_priority, v_category, v_metadata, now(), now(), now()
    );

    v_message_id := gen_random_uuid();
    INSERT INTO public.support_ticket_messages (
        id, ticket_id, sender_type, sender_user_id, sender_email, body, channel, metadata, created_at
    ) VALUES (
        v_message_id, v_ticket_id, 'user', v_effective_user_id, v_effective_email, v_body, 'in_app', '{}'::jsonb, now()
    );

    INSERT INTO public.support_ticket_routing (
        ticket_id, routing_token, created_at
    ) VALUES (
        v_ticket_id, v_routing_token, now()
    );

    INSERT INTO public.support_ticket_events (
        ticket_id, event_type, actor_id, actor_type, new_state
    ) VALUES (
        v_ticket_id, 'ticket_created', v_effective_user_id, 'user',
        jsonb_build_object('ticket_code', v_ticket_code, 'subject', v_subject, 'priority', v_priority, 'category', v_category)
    );

    -- 6. Enqueue Outbox Notification with Full HTML Escaping (XSS / Email HTML Injection Safe)
    v_escaped_code := public.escape_html_text(v_ticket_code);
    v_escaped_email := public.escape_html_text(v_effective_email);
    v_escaped_subject := public.escape_html_text(v_subject);
    v_escaped_body := replace(public.escape_html_text(v_body), E'\n', '<br/>');
    v_outbox_subject := left('[Ticket #' || v_ticket_code || '] ' || v_subject, 255);

    INSERT INTO public.support_email_outbox (
        ticket_id,
        recipient_email,
        recipient_type,
        reply_to_address,
        subject,
        body_html,
        body_text,
        deduplication_key,
        status,
        next_attempt_at
    ) VALUES (
        v_ticket_id,
        'tasklypets@gmail.com',
        'developer',
        'reply+tk_' || lower(replace(v_ticket_code, '-', '')) || '_' || v_routing_token || '@d893f1.resend.app',
        v_outbox_subject,
        '<h3>New Taskly Support Ticket: ' || v_escaped_code || '</h3>' ||
        '<p><strong>User:</strong> ' || v_escaped_email || '</p>' ||
        '<p><strong>Subject:</strong> ' || v_escaped_subject || '</p>' ||
        '<hr/><p>' || v_escaped_body || '</p>' ||
        '<hr/><p style="color:#666; font-size:12px;">Reply directly to this email to respond to the customer.</p>',
        'New Taskly Support Ticket: ' || v_ticket_code || E'\n' ||
        'User: ' || v_effective_email || E'\n' ||
        'Subject: ' || v_subject || E'\n\n' ||
        v_body || E'\n\n' ||
        '---' || E'\n' || 'Reply directly to this email to respond to the customer.',
        'ticket-created-' || v_ticket_id::TEXT,
        'pending',
        now()
    );

    IF v_idempotency_key IS NOT NULL THEN
        INSERT INTO public.support_ticket_idempotency (
            user_id, idempotency_key, ticket_id, request_hash, created_at
        ) VALUES (
            v_effective_user_id, v_idempotency_key, v_ticket_id, v_request_hash, now()
        );
    END IF;

    SELECT jsonb_build_object(
        'success', true,
        'is_replay', false,
        'ticket', jsonb_build_object(
            'id', v_ticket_id,
            'ticket_code', v_ticket_code,
            'user_id', v_effective_user_id,
            'user_email', v_effective_email,
            'subject', v_subject,
            'status', 'open',
            'priority', v_priority,
            'category', v_category,
            'metadata', v_metadata,
            'created_at', now(),
            'last_message_at', now()
        ),
        'initial_message_id', v_message_id
    ) INTO v_result;

    RETURN v_result;
END;
$$;

-- ============================================================================
-- 3. Hardened Procedure 2: Add Support Ticket Message Atomic
--    Preserves exact 7-argument signature and return projection from Migration 007
-- ============================================================================

CREATE OR REPLACE FUNCTION public.add_support_ticket_message_atomic(
    p_ticket_id UUID,
    p_user_id UUID,
    p_body TEXT,
    p_idempotency_key VARCHAR DEFAULT NULL,
    p_request_hash VARCHAR DEFAULT NULL,
    p_channel VARCHAR DEFAULT 'in_app',
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_caller_role TEXT;
    v_jwt_uid UUID;
    v_jwt_email TEXT;
    v_effective_user_id UUID;
    v_sender_email VARCHAR(255);
    v_body TEXT;
    v_idempotency_key VARCHAR(128);
    v_request_hash VARCHAR(64);
    v_ticket RECORD;
    v_existing_idemp RECORD;
    v_existing_msg RECORD;
    v_message_id UUID;
    v_routing_token VARCHAR(64);
    v_channel VARCHAR(16);
    v_metadata JSONB;
    v_safe_subject TEXT;
    v_escaped_code TEXT;
    v_escaped_email TEXT;
    v_escaped_body TEXT;
    v_outbox_subject VARCHAR(255);
    v_result JSONB;
BEGIN
    -- 1. Fail-Closed Caller Authorization Using Authenticated JWT Identity
    v_caller_role := COALESCE(auth.role(), '');

    IF v_caller_role = 'service_role' THEN
        IF p_user_id IS NULL THEN
            RAISE EXCEPTION 'Ticket ID and User ID are required' USING ERRCODE = '22023';
        END IF;
        v_effective_user_id := p_user_id;
    ELSIF v_caller_role = 'authenticated' THEN
        v_jwt_uid := auth.uid();
        IF v_jwt_uid IS NULL THEN
            RAISE EXCEPTION 'Authentication required: missing JWT subject claim' USING ERRCODE = '42501';
        END IF;
        IF p_user_id IS NULL OR v_jwt_uid <> p_user_id THEN
            RAISE EXCEPTION 'Caller identity mismatch: cannot add message for another user' USING ERRCODE = '42501';
        END IF;
        v_jwt_email := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
        IF v_jwt_email = '' THEN
            RAISE EXCEPTION 'Authentication required: missing JWT email claim' USING ERRCODE = '42501';
        END IF;
        v_effective_user_id := v_jwt_uid;
    ELSE
        RAISE EXCEPTION 'Authentication required: unauthorized caller role' USING ERRCODE = '42501';
    END IF;

    -- 2. Strict Input Validation
    IF p_ticket_id IS NULL THEN
        RAISE EXCEPTION 'Ticket ID and User ID are required' USING ERRCODE = '22023';
    END IF;

    IF p_body IS NULL OR p_body ~ E'[\\x01-\\x08\\x0B\\x0C\\x0E-\\x1F\\x7F]' THEN
        RAISE EXCEPTION 'Message body contains invalid control characters' USING ERRCODE = '22023';
    END IF;
    v_body := trim(p_body);
    IF length(v_body) = 0 OR length(v_body) > 10000 THEN
        RAISE EXCEPTION 'Message body must be between 1 and 10000 characters' USING ERRCODE = '22023';
    END IF;

    IF p_channel IS NULL OR length(trim(p_channel)) = 0 THEN
        v_channel := 'in_app';
    ELSE
        v_channel := lower(trim(p_channel));
        IF v_channel NOT IN ('in_app', 'email') THEN
            RAISE EXCEPTION 'Invalid channel value: must be in_app or email' USING ERRCODE = '22023';
        END IF;
    END IF;

    v_metadata := COALESCE(p_metadata, '{}'::jsonb);
    IF jsonb_typeof(v_metadata) <> 'object' THEN
        RAISE EXCEPTION 'Metadata must be a JSON object' USING ERRCODE = '22023';
    END IF;
    IF octet_length(v_metadata::text) > 8192 THEN
        RAISE EXCEPTION 'Metadata exceeds maximum allowed size of 8192 bytes' USING ERRCODE = '22023';
    END IF;

    IF p_idempotency_key IS NOT NULL AND length(trim(p_idempotency_key)) > 0 THEN
        IF p_idempotency_key ~ '[[:cntrl:]]' THEN
            RAISE EXCEPTION 'Idempotency key must not contain control characters' USING ERRCODE = '22023';
        END IF;
        v_idempotency_key := trim(p_idempotency_key);
        IF length(v_idempotency_key) > 128 THEN
            RAISE EXCEPTION 'Idempotency key must not exceed 128 characters' USING ERRCODE = '22023';
        END IF;
        IF p_request_hash IS NULL OR p_request_hash ~ '[[:cntrl:]]'
           OR length(trim(p_request_hash)) = 0 OR length(trim(p_request_hash)) > 64 THEN
            RAISE EXCEPTION 'Request hash (1-64 characters) is required when idempotency key is provided' USING ERRCODE = '22023';
        END IF;
        v_request_hash := trim(p_request_hash);
    ELSE
        v_idempotency_key := NULL;
        v_request_hash := NULL;
    END IF;

    -- 3. Ticket Row Lock & Ownership Verification
    SELECT * INTO v_ticket
    FROM public.support_tickets
    WHERE id = p_ticket_id
    FOR UPDATE;

    IF NOT FOUND THEN
        SELECT jsonb_build_object('success', false, 'error_code', 'TICKET_NOT_FOUND', 'error_message', 'Ticket does not exist') INTO v_result;
        RETURN v_result;
    END IF;

    IF v_ticket.user_id <> v_effective_user_id THEN
        INSERT INTO public.support_security_incidents (
            incident_type, severity, target_identifier, details
        ) VALUES (
            'unauthorized_ticket_message_attempt', 'high', p_ticket_id::text,
            jsonb_build_object('caller_id', v_effective_user_id, 'actual_owner_id', v_ticket.user_id)
        );

        SELECT jsonb_build_object('success', false, 'error_code', 'ACCESS_DENIED', 'error_message', 'You do not have access to this ticket') INTO v_result;
        RETURN v_result;
    END IF;

    IF v_ticket.status = 'closed' THEN
        SELECT jsonb_build_object(
            'success', false,
            'error_code', 'TICKET_CLOSED',
            'error_message', 'Cannot add message: ticket is closed'
        ) INTO v_result;
        RETURN v_result;
    END IF;

    -- Use verified JWT email for authenticated callers, falling back to ticket email for service_role
    IF v_caller_role = 'authenticated' THEN
        v_sender_email := v_jwt_email;
    ELSE
        v_sender_email := v_ticket.user_email;
    END IF;

    -- 4. Idempotency Check with Transaction-Scoped Advisory Lock
    IF v_idempotency_key IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('msg_idemp:' || v_effective_user_id::text || ':' || v_idempotency_key));

        SELECT * INTO v_existing_idemp
        FROM public.support_message_idempotency
        WHERE user_id = v_effective_user_id AND idempotency_key = v_idempotency_key
        FOR UPDATE;

        IF v_existing_idemp.message_id IS NOT NULL THEN
            IF v_existing_idemp.request_hash IS DISTINCT FROM v_request_hash THEN
                INSERT INTO public.support_security_incidents (
                    incident_type, severity, target_identifier, details
                ) VALUES (
                    'message_idempotency_hash_mismatch', 'medium', v_idempotency_key,
                    jsonb_build_object('user_id', v_effective_user_id, 'ticket_id', p_ticket_id)
                );

                SELECT jsonb_build_object('success', false, 'error_code', 'IDEMPOTENCY_MISMATCH', 'error_message', 'Idempotency key reused with different message content') INTO v_result;
                RETURN v_result;
            END IF;

            SELECT id, ticket_id, sender_type, sender_user_id, sender_email, body, channel, metadata, created_at
            INTO v_existing_msg
            FROM public.support_ticket_messages
            WHERE id = v_existing_idemp.message_id;

            SELECT jsonb_build_object(
                'success', true,
                'is_replay', true,
                'message', jsonb_build_object(
                    'id', v_existing_msg.id,
                    'ticket_id', v_existing_msg.ticket_id,
                    'sender_type', v_existing_msg.sender_type,
                    'sender_user_id', v_existing_msg.sender_user_id,
                    'sender_email', v_existing_msg.sender_email,
                    'body', v_existing_msg.body,
                    'channel', v_existing_msg.channel,
                    'metadata', v_existing_msg.metadata,
                    'created_at', v_existing_msg.created_at
                )
            ) INTO v_result;
            RETURN v_result;
        END IF;
    END IF;

    -- 5. Atomic Message Insertion & Ticket Update
    v_message_id := gen_random_uuid();
    INSERT INTO public.support_ticket_messages (
        id, ticket_id, sender_type, sender_user_id, sender_email, body, channel, metadata, created_at
    ) VALUES (
        v_message_id, p_ticket_id, 'user', v_effective_user_id, v_sender_email, v_body, v_channel, v_metadata, now()
    );

    UPDATE public.support_tickets
    SET last_message_at = now(),
        status = CASE WHEN status IN ('waiting_customer', 'resolved') THEN 'open' ELSE status END,
        updated_at = now()
    WHERE id = p_ticket_id;

    INSERT INTO public.support_ticket_events (
        ticket_id, event_type, actor_id, actor_type, new_state
    ) VALUES (
        p_ticket_id, 'message_added', v_effective_user_id, 'user',
        jsonb_build_object('message_id', v_message_id, 'sender_type', 'user', 'channel', v_channel)
    );

    -- 6. Enqueue Outbox Notification with Full HTML Escaping & Safe Subject Clamping
    SELECT routing_token INTO v_routing_token FROM public.support_ticket_routing WHERE ticket_id = p_ticket_id LIMIT 1;
    IF v_routing_token IS NOT NULL THEN
        v_safe_subject := regexp_replace(COALESCE(v_ticket.subject, ''), '[[:cntrl:]]+', ' ', 'g');
        v_escaped_code := public.escape_html_text(v_ticket.ticket_code);
        v_escaped_email := public.escape_html_text(v_sender_email);
        v_escaped_body := replace(public.escape_html_text(v_body), E'\n', '<br/>');
        v_outbox_subject := left('Re: [Ticket #' || v_ticket.ticket_code || '] ' || v_safe_subject, 255);

        INSERT INTO public.support_email_outbox (
            ticket_id,
            recipient_email,
            recipient_type,
            reply_to_address,
            subject,
            body_html,
            body_text,
            deduplication_key,
            status,
            next_attempt_at
        ) VALUES (
            p_ticket_id,
            'tasklypets@gmail.com',
            'developer',
            'reply+tk_' || lower(replace(v_ticket.ticket_code, '-', '')) || '_' || v_routing_token || '@d893f1.resend.app',
            v_outbox_subject,
            '<p>New follow-up from ' || v_escaped_email || ' on ticket #' || v_escaped_code || ':</p>' ||
            '<hr/><p>' || v_escaped_body || '</p>' ||
            '<hr/><p style="color:#666; font-size:12px;">Reply directly to this email to respond to the customer.</p>',
            'New follow-up on ticket #' || v_ticket.ticket_code || E'\n' ||
            'From: ' || v_sender_email || E'\n\n' ||
            v_body || E'\n\n' ||
            '---' || E'\n' || 'Reply directly to this email to respond to the customer.',
            'message-created-' || v_message_id::TEXT,
            'pending',
            now()
        );
    END IF;

    IF v_idempotency_key IS NOT NULL THEN
        INSERT INTO public.support_message_idempotency (
            user_id, idempotency_key, ticket_id, message_id, request_hash, created_at
        ) VALUES (
            v_effective_user_id, v_idempotency_key, p_ticket_id, v_message_id, v_request_hash, now()
        );
    END IF;

    SELECT jsonb_build_object(
        'success', true,
        'is_replay', false,
        'message', jsonb_build_object(
            'id', v_message_id,
            'ticket_id', p_ticket_id,
            'sender_type', 'user',
            'sender_user_id', v_effective_user_id,
            'sender_email', v_sender_email,
            'body', v_body,
            'channel', v_channel,
            'metadata', v_metadata,
            'created_at', now()
        )
    ) INTO v_result;

    RETURN v_result;
END;
$$;

-- ============================================================================
-- 4. Re-assert Strict Function Grants & Revokes
-- ============================================================================

REVOKE ALL ON FUNCTION public.create_support_ticket_atomic(UUID, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_support_ticket_atomic(UUID, VARCHAR, VARCHAR, TEXT, VARCHAR, VARCHAR, VARCHAR, VARCHAR, JSONB) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.add_support_ticket_message_atomic(UUID, UUID, TEXT, VARCHAR, VARCHAR, VARCHAR, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_support_ticket_message_atomic(UUID, UUID, TEXT, VARCHAR, VARCHAR, VARCHAR, JSONB) TO authenticated, service_role;

COMMIT;
