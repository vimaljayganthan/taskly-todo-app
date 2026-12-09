const fs = require('fs');
const fsPromises = fs.promises;
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
function getDataFile() {
  return process.env.TODO_DATA_FILE || path.join(DATA_DIR, 'todos.json');
}

const defaultTodos = [
  {
    id: 'sample-1',
    title: 'Finish AIML assignment',
    description: 'Complete gradient descent exercises and model evaluation',
    dueDate: new Date().toISOString().split('T')[0],
    time: '2:00 PM',
    priority: 'High',
    category: 'Study',
    reminder: true,
    completed: false,
    createdAt: new Date().toISOString()
  },
  {
    id: 'sample-2',
    title: 'Update project report',
    description: 'Review Q4 deliverables and push presentation slides',
    dueDate: new Date().toISOString().split('T')[0],
    time: '4:00 PM',
    priority: 'Medium',
    category: 'Project',
    reminder: false,
    completed: true,
    createdAt: new Date(Date.now() - 3600000).toISOString()
  },
  {
    id: 'sample-3',
    title: 'Team meeting',
    description: 'Weekly sprint planning and backlog grooming with engineers',
    dueDate: new Date().toISOString().split('T')[0],
    time: '5:30 PM',
    priority: 'Medium',
    category: 'Work',
    reminder: true,
    completed: false,
    createdAt: new Date(Date.now() - 7200000).toISOString()
  },
  {
    id: 'sample-4',
    title: 'Build ColdGuard UI',
    description: 'Complete dashboard and connect with FastAPI backend',
    dueDate: new Date(Date.now() + 86400000).toISOString().split('T')[0],
    time: '6:00 PM',
    priority: 'High',
    category: 'Project',
    reminder: true,
    completed: false,
    createdAt: new Date(Date.now() - 10800000).toISOString()
  }
];

// ==============================================================================
// 1. Local File-Based Storage Adapter (Local Development & Fallback)
// ==============================================================================
class FileStorageAdapter {
  constructor(filePath) {
    this.filePath = filePath || getDataFile();
    this.tombstonesFilePath = `${this.filePath}.tombstones.json`;
    this.dataDir = path.dirname(this.filePath);
    this._lock = Promise.resolve();
    this.init();
  }

  _withLock(fn) {
    const run = this._lock.then(() => fn(), () => fn());
    this._lock = run.catch(() => {});
    return run;
  }

  _tombstoneKey(id, userId = null) {
    const scope = (typeof userId === 'string' && userId.trim()) ? userId.trim() : '__default__';
    return `${scope}::${id}`;
  }

  async _readTombstonesMap() {
    try {
      const raw = await fsPromises.readFile(this.tombstonesFilePath, 'utf8');
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return {};
      }
      throw err;
    }
  }

  async _writeTombstonesMap(map) {
    const tempFile = `${this.tombstonesFilePath}.${crypto.randomUUID()}.tmp`;
    try {
      await fsPromises.writeFile(tempFile, JSON.stringify(map || {}, null, 2), 'utf8');
      await fsPromises.rename(tempFile, this.tombstonesFilePath);
    } catch (err) {
      try {
        if (fs.existsSync(tempFile)) await fsPromises.unlink(tempFile);
      } catch (_) {}
      throw err;
    }
  }

  async recordTombstone(id, userId = null) {
    if (!id) return null;
    const map = await this._readTombstonesMap();
    const key = this._tombstoneKey(id, userId);
    const entry = {
      id: String(id),
      user_id: (typeof userId === 'string' && userId.trim()) ? userId.trim() : null,
      deletedAt: new Date().toISOString()
    };
    map[key] = entry;
    await this._writeTombstonesMap(map);
    return entry;
  }

  async isTombstoned(id, userId = null) {
    if (!id) return false;
    const map = await this._readTombstonesMap();
    return Boolean(Object.prototype.hasOwnProperty.call(map, this._tombstoneKey(id, userId)));
  }

  async getTombstones(userId = null) {
    const map = await this._readTombstonesMap();
    const scope = (typeof userId === 'string' && userId.trim()) ? userId.trim() : '__default__';
    const prefix = `${scope}::`;
    return Object.entries(map)
      .filter(([key]) => key.startsWith(prefix))
      .map(([, val]) => ({ id: val.id, deletedAt: val.deletedAt }));
  }

  init() {
    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
      if (!fs.existsSync(this.filePath)) {
        fs.writeFileSync(this.filePath, JSON.stringify(defaultTodos, null, 2), 'utf8');
      }
    } catch (err) {
      // In read-only serverless filesystems (e.g. Vercel / AWS Lambda), gracefully log warning
      console.warn(`[FileStorageAdapter] Warning: Could not initialize local data directory (${err.message}). Expected in serverless production environments.`);
    }
  }

  async getAllTasks(userId = null) {
    try {
      const raw = await fsPromises.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const all = Array.isArray(parsed) ? parsed : [];
      if (!userId) return all;
      return all.filter(t => t.user_id === userId || t.userId === userId);
    } catch (err) {
      if (err.code === 'ENOENT') {
        return defaultTodos;
      }
      console.error('Error reading local todos file:', err);
      return [];
    }
  }

  async createTask(todo, userId = null) {
    return this._withLock(async () => {
      const ownerId = userId || todo?.user_id || todo?.userId || null;
      if (todo && todo.id && await this.isTombstoned(todo.id, ownerId)) {
        const tombErr = new Error('Task was deleted and cannot be recreated with the same ID');
        tombErr.statusCode = 410;
        tombErr.code = 'TODO_DELETED';
        throw tombErr;
      }
      const todos = await this.getAllTasks();
      if (todo && todo.id) {
        const foreign = todos.find(t => t && t.id === todo.id && ownerId && (t.user_id || t.userId) && (t.user_id || t.userId) !== ownerId);
        if (foreign) {
          const conflictErr = new Error('Task ID conflict: task belongs to another user');
          conflictErr.statusCode = 409;
          throw conflictErr;
        }
      }
      if (userId) {
        todo.user_id = userId;
        todo.userId = userId;
      }
      if (todo.completed === true && !todo.completedAt) {
        todo.completedAt = todo.updatedAt || todo.createdAt || new Date().toISOString();
      } else if (todo.completed !== true) {
        todo.completedAt = null;
      }
      const existingIdx = todos.findIndex(t => t && t.id === todo.id && (!userId || t.user_id === userId || t.userId === userId));
      if (existingIdx !== -1) {
        todos[existingIdx] = Object.assign({}, todos[existingIdx], todo);
        await this._writeTodos(todos);
        return todos[existingIdx];
      }
      todos.unshift(todo);
      await this._writeTodos(todos);
      return todo;
    });
  }

  async updateTask(id, fields, userId = null) {
    return this._withLock(async () => {
      const todos = await this.getAllTasks();
      const index = todos.findIndex(t => {
        if (t.id !== id) return false;
        if (!userId) return true;
        return t.user_id === userId || t.userId === userId;
      });
      if (index === -1) return null;

      const nextFields = Object.assign({}, fields);
      if (typeof nextFields.completed === 'boolean' && nextFields.completedAt === undefined) {
        nextFields.completedAt = nextFields.completed ? (nextFields.updatedAt || new Date().toISOString()) : null;
      }
      todos[index] = Object.assign({}, todos[index], nextFields);
      await this._writeTodos(todos);
      return todos[index];
    });
  }

  async deleteTask(id, userId = null) {
    return this._withLock(async () => {
      const todos = await this.getAllTasks();
      const index = todos.findIndex(t => {
        if (t.id !== id) return false;
        if (!userId) return true;
        return t.user_id === userId || t.userId === userId;
      });
      if (index === -1) return false;

      const deletedTodo = todos[index];
      const nextTodos = todos.slice();
      nextTodos.splice(index, 1);
      await this.recordTombstone(id, userId || deletedTodo?.user_id || deletedTodo?.userId || null);
      await this._writeTodos(nextTodos);
      return true;
    });
  }

  async clearCompleted(userId = null) {
    return this._withLock(async () => {
      const todos = await this.getAllTasks();
      const initialCount = todos.length;
      const deletedItems = [];
      const remaining = todos.filter(t => {
        if (!t.completed) return true;
        if (!userId) {
          deletedItems.push(t);
          return false;
        }
        const isMatch = (t.user_id === userId || t.userId === userId);
        if (isMatch) deletedItems.push(t);
        return !isMatch;
      });
      const deletedCount = initialCount - remaining.length;
      for (const del of deletedItems) {
        await this.recordTombstone(del.id, userId || del.user_id || del.userId || null);
      }
      await this._writeTodos(remaining);
      return deletedCount;
    });
  }

  async _writeTodos(todos) {
    const tempFile = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    try {
      await fsPromises.writeFile(tempFile, JSON.stringify(todos, null, 2), 'utf8');
      await fsPromises.rename(tempFile, this.filePath);
    } catch (err) {
      console.error('Error atomically writing local todos file:', err);
      try {
        if (fs.existsSync(tempFile)) await fsPromises.unlink(tempFile);
      } catch (_) {}
      throw err;
    }
  }
}

// ==============================================================================
// 2. Production Supabase PostgreSQL Adapter (Vercel Serverless Ready)
// ==============================================================================
class SupabaseStorageAdapter {
  constructor(supabaseClient, tableName = 'todos', tombstoneTable = 'todo_tombstones') {
    if (!supabaseClient) {
      throw new Error('Supabase client instance is required');
    }
    this.client = supabaseClient;
    this.tableName = tableName;
    this.tombstoneTable = tombstoneTable;
    // Fallback only used when unit-test mock client lacks .upsert() table support
    this._ephemeralTombstones = new Map();
  }

  _mapFromDb(row) {
    if (!row) return null;
    const completed = Boolean(row.completed);
    const createdAt = row.created_at || row.createdAt || new Date().toISOString();
    const updatedAt = row.updated_at || row.updatedAt || null;
    const completedAt = completed
      ? (row.completed_at || row.completedAt || updatedAt || createdAt)
      : null;
    const mapped = {
      id: row.id,
      title: row.title,
      completed,
      dueDate: row.due_date || row.dueDate || null,
      time: row.time || null,
      description: row.description || '',
      priority: row.priority || 'Medium',
      category: row.category || 'Personal',
      reminder: Boolean(row.reminder),
      createdAt,
      updatedAt,
      completedAt
    };
    const uid = row.user_id || row.userId;
    if (uid) {
      mapped.userId = uid;
      mapped.user_id = uid;
    }
    return mapped;
  }

  _isMissingColumnError(err, columnName) {
    const msg = String(err?.message || err?.details || '').toLowerCase();
    return Boolean(msg && msg.includes(columnName.toLowerCase()) && (msg.includes('column') || msg.includes('schema cache') || msg.includes('pgrst204')));
  }

  _isMissingTableError(err, tableName) {
    const code = String(err?.code || '').toUpperCase();
    const msg = String(err?.message || err?.details || '').toLowerCase();
    return Boolean(
      code === '42P01' ||
      code === 'PGRST205' ||
      (msg && msg.includes(tableName.toLowerCase()) && (msg.includes('does not exist') || msg.includes('could not find the table')))
    );
  }

  _isMissingFunctionError(err, functionName) {
    const code = String(err?.code || '').toUpperCase();
    const msg = String(err?.message || err?.details || '').toLowerCase();
    return Boolean(
      code === '42883' ||
      code === 'PGRST202' ||
      (msg && msg.includes(functionName.toLowerCase()) && (msg.includes('does not exist') || msg.includes('could not find the function')))
    );
  }

  _failClosedError(err, prefix) {
    const msg = err?.message || String(err || 'Unknown database error');
    const wrapped = err instanceof Error ? err : new Error(`${prefix}: ${msg}`);
    if (!wrapped.statusCode) {
      wrapped.statusCode = 503;
    }
    return wrapped;
  }

  async recordTombstone(id, userId) {
    const validUserId = this._validateUserId(userId, 'recordTombstone');
    if (!id || typeof id !== 'string') return null;
    const deletedAt = new Date().toISOString();
    try {
      const q = this.client.from(this.tombstoneTable);
      if (q && typeof q.upsert === 'function') {
        const { error } = await q.upsert(
          { user_id: validUserId, todo_id: id, deleted_at: deletedAt },
          { onConflict: 'user_id,todo_id' }
        );
        if (error) {
          if (this._isMissingTableError(error, this.tombstoneTable)) {
            return null;
          }
          throw error;
        }
        return { id, deletedAt };
      }
      // Lightweight test-mock fallback without .upsert() avoids polluting single-map todos mocks
      this._ephemeralTombstones.set(`${validUserId}::${id}`, { id, deletedAt });
      return { id, deletedAt };
    } catch (err) {
      if (this._isMissingTableError(err, this.tombstoneTable)) {
        return null;
      }
      console.error(`[SupabaseStorageAdapter] Fail-closed tombstone write error for ${id}:`, err.message || err);
      throw this._failClosedError(err, 'Tombstone persistence failed');
    }
  }

  async isTombstoned(id, userId) {
    const validUserId = this._validateUserId(userId, 'isTombstoned');
    if (!id || typeof id !== 'string') return false;
    if (this._ephemeralTombstones.has(`${validUserId}::${id}`)) {
      return true;
    }
    try {
      const q = this.client.from(this.tombstoneTable);
      if (!q || typeof q.upsert !== 'function') {
        return false;
      }
      const { data, error } = await q
        .select('todo_id, deleted_at, user_id')
        .eq('user_id', validUserId)
        .eq('todo_id', id);

      if (error) {
        if (this._isMissingTableError(error, this.tombstoneTable)) {
          return false;
        }
        throw error;
      }
      return Array.isArray(data) && data.some(r => r && r.todo_id === id && (!r.user_id || r.user_id === validUserId));
    } catch (err) {
      if (this._isMissingTableError(err, this.tombstoneTable)) {
        return false;
      }
      console.error(`[SupabaseStorageAdapter] Fail-closed tombstone lookup error for ${id}:`, err.message || err);
      throw this._failClosedError(err, 'Tombstone verification failed');
    }
  }

  async getTombstones(userId) {
    const validUserId = this._validateUserId(userId, 'getTombstones');
    const results = new Map();
    const prefix = `${validUserId}::`;
    for (const [k, v] of this._ephemeralTombstones.entries()) {
      if (k.startsWith(prefix)) {
        results.set(v.id, { id: v.id, deletedAt: v.deletedAt });
      }
    }
    try {
      const q = this.client.from(this.tombstoneTable);
      if (q && typeof q.upsert === 'function') {
        const PAGE_SIZE = 1000;
        let offset = 0;
        while (true) {
          let query = q
            .select('todo_id, deleted_at, user_id')
            .eq('user_id', validUserId);
          const supportsRange = Boolean(query && typeof query.range === 'function');
          if (supportsRange) {
            query = query.range(offset, offset + PAGE_SIZE - 1);
          }
          const { data, error } = await query;
          if (error) {
            if (!this._isMissingTableError(error, this.tombstoneTable)) {
              throw error;
            }
            break;
          }
          const rows = Array.isArray(data) ? data : [];
          for (const row of rows) {
            if (row && row.todo_id && (!row.user_id || row.user_id === validUserId)) {
              results.set(row.todo_id, { id: row.todo_id, deletedAt: row.deleted_at || null });
            }
          }
          if (!supportsRange || rows.length < PAGE_SIZE) {
            break;
          }
          offset += PAGE_SIZE;
        }
      }
    } catch (err) {
      if (!this._isMissingTableError(err, this.tombstoneTable)) {
        console.error('[SupabaseStorageAdapter] Fail-closed tombstone list error:', err.message || err);
        throw this._failClosedError(err, 'Tombstone list retrieval failed');
      }
    }
    return Array.from(results.values());
  }

  _validateUserId(userId, operationName) {
    if (typeof userId !== 'string' || !userId.trim()) {
      throw new Error(`[SupabaseStorageAdapter] Mandatory userId is missing, empty, or invalid for ${operationName}`);
    }
    return userId.trim();
  }

  async getAllTasks(userId) {
    const validUserId = this._validateUserId(userId, 'getAllTasks');
    try {
      const PAGE_SIZE = 1000;
      const allRows = [];
      let offset = 0;
      while (true) {
        let query = this.client
          .from(this.tableName)
          .select('*')
          .eq('user_id', validUserId)
          .order('created_at', { ascending: false });
        const supportsRange = Boolean(query && typeof query.range === 'function');
        if (supportsRange) {
          query = query.range(offset, offset + PAGE_SIZE - 1);
        }
        const { data, error } = await query;

        if (error) {
          throw error;
        }
        const page = Array.isArray(data) ? data : [];
        allRows.push(...page);
        if (!supportsRange || page.length < PAGE_SIZE) {
          break;
        }
        offset += PAGE_SIZE;
      }
      return allRows.map(row => this._mapFromDb(row));
    } catch (err) {
      console.error('[SupabaseStorageAdapter] Error fetching tasks:', err.message || err);
      throw new Error(`Supabase query failed: ${err.message || err}`);
    }
  }

  async createTask(todo, userId) {
    const validUserId = this._validateUserId(userId, 'createTask');
    if (!todo || typeof todo !== 'object') {
      throw new Error('[SupabaseStorageAdapter] Invalid todo object for createTask');
    }
    try {
      if (todo.id && await this.isTombstoned(todo.id, validUserId)) {
        const tombErr = new Error('Task was deleted and cannot be recreated with the same ID');
        tombErr.statusCode = 410;
        tombErr.code = 'TODO_DELETED';
        throw tombErr;
      }

      // Always assign user_id from the authenticated userId argument.
      // Never trust todo.user_id or todo.userId supplied by the request body.
      const payload = {
        id: todo.id,
        user_id: validUserId,
        title: todo.title,
        completed: Boolean(todo.completed),
        due_date: todo.dueDate !== undefined ? todo.dueDate : (todo.due_date || null),
        created_at: todo.createdAt || todo.created_at || new Date().toISOString()
      };
      if (todo.time !== undefined) payload.time = todo.time;
      if (todo.description !== undefined) payload.description = todo.description;
      if (todo.priority !== undefined) payload.priority = todo.priority;
      if (todo.category !== undefined) payload.category = todo.category;
      if (todo.reminder !== undefined) payload.reminder = Boolean(todo.reminder);
      if (todo.updatedAt || todo.updated_at) payload.updated_at = todo.updatedAt || todo.updated_at;
      if (todo.completedAt || todo.completed_at) payload.completed_at = todo.completedAt || todo.completed_at;

      let { data, error } = await this.client
        .from(this.tableName)
        .insert(payload)
        .select()
        .single();

      if (error && payload.completed_at !== undefined && this._isMissingColumnError(error, 'completed_at')) {
        const legacyPayload = Object.assign({}, payload);
        delete legacyPayload.completed_at;
        ({ data, error } = await this.client
          .from(this.tableName)
          .insert(legacyPayload)
          .select()
          .single());
      }

      if (error && (error.code === '23505' || /duplicate key|already exists|unique constraint/i.test(String(error.message || ''))) && payload.id) {
        const { data: existingRow, error: lookupError } = await this.client
          .from(this.tableName)
          .select('*')
          .eq('id', payload.id)
          .maybeSingle();

        if (!lookupError && existingRow) {
          if (existingRow.user_id && existingRow.user_id !== validUserId) {
            const conflictErr = new Error('Task ID conflict: task belongs to another user');
            conflictErr.statusCode = 409;
            throw conflictErr;
          }
          const converged = await this.updateTask(payload.id, todo, validUserId);
          return converged || this._mapFromDb(existingRow);
        }
        const conflictErr = new Error('Task ID conflict: task already exists');
        conflictErr.statusCode = 409;
        throw conflictErr;
      }

      if (error) {
        throw error;
      }

      return this._mapFromDb(data || payload);
    } catch (err) {
      if (err && err.statusCode) {
        throw err;
      }
      console.error(`[SupabaseStorageAdapter] Error creating task ${todo?.id}:`, err.message || err);
      throw new Error(`Supabase insert failed: ${err.message || err}`);
    }
  }

  async updateTask(id, fields, userId) {
    const validUserId = this._validateUserId(userId, 'updateTask');
    if (!id || typeof id !== 'string') {
      throw new Error('[SupabaseStorageAdapter] Task ID is required for updateTask');
    }
    try {
      const payload = {};
      if (fields.title !== undefined) payload.title = fields.title;
      if (fields.completed !== undefined) payload.completed = Boolean(fields.completed);
      if (fields.dueDate !== undefined || fields.due_date !== undefined) {
        payload.due_date = fields.dueDate !== undefined ? fields.dueDate : fields.due_date;
      }
      if (fields.time !== undefined) payload.time = fields.time;
      if (fields.description !== undefined) payload.description = fields.description;
      if (fields.priority !== undefined) payload.priority = fields.priority;
      if (fields.category !== undefined) payload.category = fields.category;
      if (fields.reminder !== undefined) payload.reminder = Boolean(fields.reminder);
      payload.updated_at = fields.updatedAt || fields.updated_at || new Date().toISOString();
      if (fields.completedAt !== undefined || fields.completed_at !== undefined) {
        payload.completed_at = fields.completedAt !== undefined ? fields.completedAt : fields.completed_at;
      } else if (fields.completed !== undefined) {
        payload.completed_at = fields.completed ? payload.updated_at : null;
      }

      let { data, error } = await this.client
        .from(this.tableName)
        .update(payload)
        .eq('id', id)
        .eq('user_id', validUserId)
        .select();

      if (error && payload.completed_at !== undefined && this._isMissingColumnError(error, 'completed_at')) {
        const legacyPayload = Object.assign({}, payload);
        delete legacyPayload.completed_at;
        ({ data, error } = await this.client
          .from(this.tableName)
          .update(legacyPayload)
          .eq('id', id)
          .eq('user_id', validUserId)
          .select());
      }

      if (error) {
        throw error;
      }

      if (!data || data.length === 0) {
        return null;
      }

      return this._mapFromDb(data[0]);
    } catch (err) {
      console.error(`[SupabaseStorageAdapter] Error updating task ${id}:`, err.message || err);
      throw new Error(`Supabase update failed: ${err.message || err}`);
    }
  }

  async deleteTask(id, userId) {
    const validUserId = this._validateUserId(userId, 'deleteTask');
    if (!id || typeof id !== 'string') {
      throw new Error('[SupabaseStorageAdapter] Task ID is required for deleteTask');
    }
    try {
      if (typeof this.client.rpc === 'function') {
        const { data: rpcData, error: rpcError } = await this.client.rpc(
          'delete_todo_with_tombstone',
          { p_todo_id: id }
        );
        if (!rpcError) {
          return Boolean(rpcData === true || rpcData?.deleted === true);
        }
        if (!this._isMissingFunctionError(rpcError, 'delete_todo_with_tombstone')) {
          throw rpcError;
        }
      }

      const { data, error } = await this.client
        .from(this.tableName)
        .delete()
        .eq('id', id)
        .eq('user_id', validUserId)
        .select();

      if (error) {
        throw error;
      }

      const deleted = Array.isArray(data) && data.length > 0;
      if (deleted) {
        await this.recordTombstone(id, validUserId);
      }
      return deleted;
    } catch (err) {
      console.error(`[SupabaseStorageAdapter] Error deleting task ${id}:`, err.message || err);
      throw this._failClosedError(err, `Supabase delete failed: ${err.message || err}`);
    }
  }

  async clearCompleted(userId) {
    const validUserId = this._validateUserId(userId, 'clearCompleted');
    try {
      if (typeof this.client.rpc === 'function') {
        const { data: rpcCount, error: rpcError } = await this.client.rpc(
          'clear_completed_todos_with_tombstones'
        );
        if (!rpcError) {
          return Number(rpcCount) || 0;
        }
        if (!this._isMissingFunctionError(rpcError, 'clear_completed_todos_with_tombstones')) {
          throw rpcError;
        }
      }

      const { data, error } = await this.client
        .from(this.tableName)
        .delete()
        .eq('completed', true)
        .eq('user_id', validUserId)
        .select();

      if (error) {
        throw error;
      }

      const rows = Array.isArray(data) ? data : [];
      for (const row of rows) {
        if (row && row.id) {
          await this.recordTombstone(row.id, validUserId);
        }
      }
      return rows.length;
    } catch (err) {
      console.error('[SupabaseStorageAdapter] Error clearing completed tasks:', err.message || err);
      throw this._failClosedError(err, `Supabase bulk delete failed: ${err.message || err}`);
    }
  }
}

// ==============================================================================
// 3. Google Cloud Firestore Adapter (Cloud Run Architecture)
// ==============================================================================
class FirestoreStorageAdapter {
  constructor(firestoreInstance, collectionName = 'todos') {
    this.firestore = firestoreInstance;
    this.collectionName = collectionName;
    this.collection = this.firestore.collection(collectionName);
    this.tombstoneCollectionName = `${collectionName}_tombstones`;
    this._ephemeralTombstones = new Map();
  }

  _getTombstoneCollection() {
    if (!this.firestore || typeof this.firestore.collection !== 'function') return null;
    try {
      const col = this.firestore.collection(this.tombstoneCollectionName);
      // Real Google Firestore supports .doc() on instance and/or exposes .path on collection;
      // avoid polluting naive single-map unit-test mocks that ignore collection names.
      if (col && (typeof this.firestore.doc === 'function' || col.path === this.tombstoneCollectionName)) {
        return col;
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  _failClosedError(err, prefix) {
    const msg = err?.message || String(err || 'Unknown Firestore error');
    const wrapped = err instanceof Error ? err : new Error(`${prefix}: ${msg}`);
    if (!wrapped.statusCode) {
      wrapped.statusCode = 503;
    }
    return wrapped;
  }

  _buildTombstoneDoc(id, validUserId) {
    const scope = validUserId || '__default__';
    const docId = `${scope}__${id}`;
    const entry = {
      id: String(id),
      todo_id: String(id),
      user_id: validUserId || null,
      deleted_at: new Date().toISOString()
    };
    return { docId, entry };
  }

  async recordTombstone(id, userId = null) {
    const validUserId = this._resolveUserId(userId);
    if (!id) return null;
    const { docId, entry } = this._buildTombstoneDoc(id, validUserId);
    const col = this._getTombstoneCollection();
    if (!col) {
      this._ephemeralTombstones.set(docId, { id: String(id), deletedAt: entry.deleted_at });
      return { id: String(id), deletedAt: entry.deleted_at };
    }
    try {
      await col.doc(docId).set(entry);
      return { id: String(id), deletedAt: entry.deleted_at };
    } catch (err) {
      console.error(`[FirestoreStorageAdapter] Fail-closed tombstone write error for ${id}:`, err.message || err);
      throw this._failClosedError(err, 'Firestore tombstone persistence failed');
    }
  }

  async isTombstoned(id, userId = null) {
    const validUserId = this._resolveUserId(userId);
    if (!id) return false;
    const scope = validUserId || '__default__';
    const docId = `${scope}__${id}`;
    if (this._ephemeralTombstones.has(docId)) {
      return true;
    }
    const col = this._getTombstoneCollection();
    if (!col) return false;
    try {
      const snap = await col.doc(docId).get();
      if (!snap || !snap.exists) return false;
      const data = typeof snap.data === 'function' ? snap.data() : null;
      return Boolean(!data || data.todo_id === String(id));
    } catch (err) {
      console.error(`[FirestoreStorageAdapter] Fail-closed tombstone lookup error for ${id}:`, err.message || err);
      throw this._failClosedError(err, 'Firestore tombstone verification failed');
    }
  }

  async getTombstones(userId = null) {
    const validUserId = this._resolveUserId(userId);
    const scope = validUserId || '__default__';
    const prefix = `${scope}__`;
    const merged = new Map();
    for (const [k, v] of this._ephemeralTombstones.entries()) {
      if (k.startsWith(prefix)) {
        merged.set(v.id, v);
      }
    }
    const col = this._getTombstoneCollection();
    if (col) {
      try {
        const query = validUserId ? col.where('user_id', '==', validUserId) : col;
        const snapshot = await query.get();
        if (snapshot && Array.isArray(snapshot.docs)) {
          snapshot.docs
            .map(doc => doc.data())
            .filter(d => d && d.todo_id && (!validUserId || d.user_id === validUserId))
            .forEach(d => merged.set(d.todo_id, { id: d.todo_id, deletedAt: d.deleted_at || null }));
        }
      } catch (err) {
        console.error('[FirestoreStorageAdapter] Fail-closed tombstone list error:', err.message || err);
        throw this._failClosedError(err, 'Firestore tombstone list retrieval failed');
      }
    }
    return Array.from(merged.values());
  }

  _resolveUserId(userId) {
    if (typeof userId === 'string' && userId.trim()) {
      return userId.trim();
    }
    const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
    if (isProd) {
      throw new Error('Unauthorized: userId is required for Firestore task operations');
    }
    return null;
  }

  async getAllTasks(userId) {
    const validUserId = this._resolveUserId(userId);
    try {
      const query = validUserId
        ? this.collection.where('user_id', '==', validUserId).orderBy('createdAt', 'desc')
        : this.collection.orderBy('createdAt', 'desc');
      const snapshot = await query.get();
      return snapshot.docs.map(doc => doc.data());
    } catch (err) {
      console.error('Firestore error fetching tasks:', err);
      throw err;
    }
  }

  async createTask(todo, userId) {
    const validUserId = this._resolveUserId(userId || todo?.user_id || todo?.userId);
    if (todo?.id && await this.isTombstoned(todo.id, validUserId)) {
      const tombErr = new Error('Task was deleted and cannot be recreated with the same ID');
      tombErr.statusCode = 410;
      tombErr.code = 'TODO_DELETED';
      throw tombErr;
    }
    const scopedTodo = validUserId ? { ...todo, user_id: validUserId, userId: validUserId } : todo;
    try {
      const docRef = this.collection.doc(scopedTodo.id);
      if (typeof docRef.get === 'function') {
        const existingDoc = await docRef.get();
        if (existingDoc && existingDoc.exists) {
          const existingData = typeof existingDoc.data === 'function' ? (existingDoc.data() || {}) : {};
          if (validUserId && (existingData.user_id || existingData.userId) && (existingData.user_id || existingData.userId) !== validUserId) {
            const conflictErr = new Error('Task ID conflict: task belongs to another user');
            conflictErr.statusCode = 409;
            throw conflictErr;
          }
        }
      }
      await docRef.set(scopedTodo);
      return scopedTodo;
    } catch (err) {
      if (err && err.statusCode) {
        throw err;
      }
      console.error(`Firestore error creating task ${scopedTodo.id}:`, err);
      throw err;
    }
  }

  async updateTask(id, fields, userId) {
    const validUserId = this._resolveUserId(userId);
    try {
      const docRef = this.collection.doc(id);
      const doc = await docRef.get();
      if (!doc.exists) {
        return null;
      }
      if (validUserId) {
        const existing = doc.data() || {};
        if ((existing.user_id || existing.userId) !== validUserId) {
          return null;
        }
      }
      const safeFields = { ...fields };
      delete safeFields.user_id;
      delete safeFields.userId;
      await docRef.update(safeFields);
      const updatedDoc = await docRef.get();
      return updatedDoc.data();
    } catch (err) {
      console.error(`Firestore error updating task ${id}:`, err);
      throw err;
    }
  }

  async deleteTask(id, userId) {
    const validUserId = this._resolveUserId(userId);
    try {
      const docRef = this.collection.doc(id);
      const doc = await docRef.get();
      if (!doc.exists) {
        return false;
      }
      if (validUserId) {
        const existing = doc.data() || {};
        if ((existing.user_id || existing.userId) !== validUserId) {
          return false;
        }
      }
      const col = this._getTombstoneCollection();
      if (col && this.firestore && typeof this.firestore.batch === 'function') {
        const batch = this.firestore.batch();
        const { docId, entry } = this._buildTombstoneDoc(id, validUserId);
        batch.delete(docRef);
        batch.set(col.doc(docId), entry);
        await batch.commit();
        return true;
      }
      await docRef.delete();
      await this.recordTombstone(id, validUserId);
      return true;
    } catch (err) {
      console.error(`Firestore error deleting task ${id}:`, err);
      throw err;
    }
  }

  async clearCompleted(userId) {
    const validUserId = this._resolveUserId(userId);
    try {
      let query = this.collection.where('completed', '==', true);
      if (validUserId) {
        query = query.where('user_id', '==', validUserId);
      }
      const snapshot = await query.get();
      if (snapshot.empty) {
        return 0;
      }
      const batch = this.firestore.batch();
      const deletedIds = [];
      snapshot.docs.forEach(doc => {
        if (doc && doc.id) deletedIds.push(doc.id);
        batch.delete(doc.ref);
      });
      const col = this._getTombstoneCollection();
      if (col) {
        for (const delId of deletedIds) {
          const { docId, entry } = this._buildTombstoneDoc(delId, validUserId);
          batch.set(col.doc(docId), entry);
        }
        await batch.commit();
        return snapshot.size;
      }
      await batch.commit();
      for (const delId of deletedIds) {
        await this.recordTombstone(delId, validUserId);
      }
      return snapshot.size;
    } catch (err) {
      console.error('Firestore error clearing completed tasks:', err);
      throw err;
    }
  }
}

// ==============================================================================
// 4. Storage Factory: Fail-Safe Resolver
// ==============================================================================
let activeAdapter = null;
let activeStoreType = 'file';
let isExplicitlySet = false;
let storageInitialized = false;

function getSupabaseAnonKey() {
  // Normal application storage must never use SUPABASE_SERVICE_ROLE_KEY
  const raw = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_KEY || null;
  return typeof raw === 'string' ? raw.trim() : raw;
}

function getSupabaseUrl() {
  const raw = process.env.SUPABASE_URL || '';
  return typeof raw === 'string' ? raw.trim() : '';
}

async function initializeStorage() {
  if (activeAdapter || storageInitialized) {
    return activeAdapter;
  }

  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const isProduction = process.env.NODE_ENV === 'production' || isVercel;
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = getSupabaseAnonKey();
  const forceSupabase = process.env.DATA_STORE === 'supabase';
  const forceFirestore = process.env.DATA_STORE === 'firestore';

  // 1. Supabase PostgreSQL Configuration (Primary Production Store for Vercel)
  if (forceSupabase || (isProduction && !forceFirestore) || (supabaseUrl && supabaseAnonKey)) {
    console.log('[Storage] Validating Supabase PostgreSQL configuration...');

    if (!supabaseUrl || !supabaseAnonKey) {
      if (forceSupabase || isProduction || isVercel) {
        console.error('[Storage FATAL] Missing Supabase configuration when Supabase storage is requested.');
        throw new Error(
          'Missing SUPABASE_URL and SUPABASE_ANON_KEY in environment variables. ' +
          (forceSupabase ? 'DATA_STORE is explicitly set to "supabase" but credentials are missing.' : 'In Vercel serverless production, ephemeral file storage is disabled.') +
          ' Please configure Supabase credentials.'
        );
      }
    } else {
      // Validate SUPABASE_URL format
      try {
        new URL(supabaseUrl);
      } catch (urlErr) {
        throw new Error(`Invalid SUPABASE_URL configured: ${supabaseUrl}`);
      }

      // Check startup connectivity without requiring unauthenticated queries that conflict with RLS
      try {
        const { createClient } = require('@supabase/supabase-js');
        const probeClient = createClient(supabaseUrl, supabaseAnonKey, {
          auth: { persistSession: false }
        });

        const { error } = await probeClient.from('todos').select('id').limit(0);
        if (error) {
          const isRlsRestriction = error.code === '42501' ||
            (error.message && (error.message.includes('permission denied') || error.message.includes('policy') || error.message.includes('row-level security')));
          if (!isRlsRestriction) {
            console.warn('[Storage] Supabase probe warning:', error.message || error);
          }
        }
      } catch (probeErr) {
        if (probeErr.code === 'ENOTFOUND' || (probeErr.message && probeErr.message.includes('fetch failed'))) {
          throw new Error(`Supabase connection probe failed: ${probeErr.message}`);
        }
      }

      console.log('[Storage] Supabase PostgreSQL configuration verified.');
      activeStoreType = 'supabase';
      storageInitialized = true;

      // In production, NEVER create a shared activeAdapter.
      // Every authenticated production request must use a request-scoped client created by getScopedStorage(req).
      if (!isProduction) {
        const { createClient } = require('@supabase/supabase-js');
        const devClient = createClient(supabaseUrl, supabaseAnonKey, {
          auth: { persistSession: false }
        });
        activeAdapter = new SupabaseStorageAdapter(devClient);
        return activeAdapter;
      }

      return null;
    }
  }

  // 2. Google Cloud Firestore Configuration (Cloud Run / GCP mode)
  if (forceFirestore || (isProduction && process.env.GOOGLE_CLOUD_PROJECT && !isVercel)) {
    console.log('[Storage] Initializing production Google Cloud Firestore adapter...');
    try {
      const { Firestore } = require('@google-cloud/firestore');
      const firestore = new Firestore({
        projectId: process.env.GOOGLE_CLOUD_PROJECT || process.env.GCP_PROJECT_ID,
        databaseId: process.env.FIRESTORE_DATABASE_ID || '(default)'
      });

      await firestore.collection('todos').limit(1).get();
      console.log('[Storage] Google Cloud Firestore connected successfully.');

      activeAdapter = new FirestoreStorageAdapter(firestore);
      activeStoreType = 'firestore';
      return activeAdapter;
    } catch (err) {
      console.error('[Storage FATAL] Could not connect to Google Cloud Firestore in production:', err);
      throw new Error(`Production Firestore initialization failed: ${err.message}. Halting to prevent data loss.`);
    }
  }

  // 3. Local development default: file storage
  console.log('[Storage] Using local JSON file storage for development.');
  activeAdapter = new FileStorageAdapter(getDataFile());
  activeStoreType = 'file';
  return activeAdapter;
}

function getStorage() {
  if (!activeAdapter) {
    const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
    const isProduction = process.env.NODE_ENV === 'production' || isVercel;

    if (isProduction) {
      throw new Error(
        'Direct un-scoped getStorage() is forbidden in production. ' +
        'Use getScopedStorage(req) with an authenticated request token to ensure RLS isolation.'
      );
    }

    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseAnonKey = getSupabaseAnonKey();

    if (supabaseUrl && supabaseAnonKey) {
      try {
        const { createClient } = require('@supabase/supabase-js');
        const supabase = createClient(supabaseUrl, supabaseAnonKey, {
          auth: { persistSession: false }
        });
        activeAdapter = new SupabaseStorageAdapter(supabase);
        activeStoreType = 'supabase';
        return activeAdapter;
      } catch (err) {
        console.error('[Storage] Error initializing Supabase client in getStorage():', err.message);
      }
    }

    if (process.env.DATA_STORE === 'supabase') {
      throw new Error('DATA_STORE is set to "supabase" but SUPABASE_URL or SUPABASE_ANON_KEY is missing or invalid.');
    }

    activeAdapter = new FileStorageAdapter(getDataFile());
    activeStoreType = 'file';
  }
  return activeAdapter;
}

function setStorage(adapter, type = 'file') {
  activeAdapter = adapter;
  activeStoreType = type;
  isExplicitlySet = true;
}

function getStorageType() {
  return activeStoreType;
}

function resetStorage() {
  activeAdapter = null;
  activeStoreType = 'file';
  isExplicitlySet = false;
  storageInitialized = false;
}

/**
 * Creates a tenant-isolated Supabase client for a specific request.
 * Uses public SUPABASE_ANON_KEY and forwards the user's verified JWT.
 * Normal application storage must never use SUPABASE_SERVICE_ROLE_KEY.
 */
function createScopedSupabaseClient(userJwt) {
  const supabaseUrl = getSupabaseUrl();
  const supabaseAnonKey = getSupabaseAnonKey();

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_ANON_KEY in server environment.');
  }

  const { createClient } = require('@supabase/supabase-js');
  const headers = {};
  if (userJwt) {
    headers.Authorization = `Bearer ${userJwt}`;
  }

  const fetchWithTimeout = (url, opts = {}) => {
    if (!opts.signal && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return fetch(url, { ...opts, signal: AbortSignal.timeout(8000) });
    }
    return fetch(url, opts);
  };

  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false },
    global: { headers, fetch: fetchWithTimeout }
  });
}

/**
 * Resolves a request-scoped storage adapter for the given HTTP request.
 * In production:
 *   - NEVER returns activeAdapter to prevent bypassing per-user RLS boundaries.
 *   - Creates a new request-scoped Supabase client using SUPABASE_ANON_KEY + req.userToken.
 *   - Fails closed if Supabase configuration is missing or request is unauthenticated.
 * In non-production:
 *   - Honors activeAdapter if injected by test harness (e.g. setStorage).
 *   - Falls back to local file storage if no userToken or activeAdapter.
 */
function getScopedStorage(req = null) {
  const isVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const isProduction = process.env.NODE_ENV === 'production' || isVercel;

  // 1. Production Mode: Strict request-scoped client isolation
  if (isProduction) {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseAnonKey = getSupabaseAnonKey();

    // Missing public Supabase configuration fails closed
    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error(
        'Missing public Supabase configuration (SUPABASE_URL and SUPABASE_ANON_KEY) in production. ' +
        'Normal task operations fail closed to protect data isolation.'
      );
    }

    // Authenticated production request: create dedicated per-request scoped client
    if (req && req.userToken) {
      const scopedClient = createScopedSupabaseClient(req.userToken);
      return new SupabaseStorageAdapter(scopedClient);
    }

    // In production, unauthenticated storage access is strictly prohibited
    throw new Error('Unauthenticated storage access is prohibited in production.');
  }

  // 2. Non-production environments (test & development):
  // Test injection: honor activeAdapter if explicitly set by test runner (e.g. mock adapters in unit tests)
  if (isExplicitlySet && activeAdapter) {
    return activeAdapter;
  }

  // If userToken is present and Supabase is configured in dev, create scoped client
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = getSupabaseAnonKey();
  if (supabaseUrl && supabaseAnonKey && req && req.userToken && !req.userToken.startsWith('mock-user:')) {
    const scopedClient = createScopedSupabaseClient(req.userToken);
    return new SupabaseStorageAdapter(scopedClient);
  }

  if (activeAdapter) {
    return activeAdapter;
  }

  // Default to development storage
  return getStorage();
}

module.exports = {
  initializeStorage,
  getStorage,
  getScopedStorage,
  createScopedSupabaseClient,
  setStorage,
  resetStorage,
  getStorageType,
  FileStorageAdapter,
  SupabaseStorageAdapter,
  FirestoreStorageAdapter
};
