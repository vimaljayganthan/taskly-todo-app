const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

function getGitHubToken() {
  try {
    const cred = execSync('printf "host=github.com\\nprotocol=https\\n\\n" | git credential-osxkeychain get', { encoding: 'utf8' });
    const match = cred.match(/password=(.+)/);
    if (match) return match[1].trim();
  } catch (_) {}
  const cred = execSync('printf "host=github.com\\nprotocol=https\\n\\n" | git credential fill', { encoding: 'utf8' });
  const match = cred.match(/password=(.+)/);
  if (!match) throw new Error('Could not retrieve GitHub token from git credential helper');
  return match[1].trim();
}

async function createRelease() {
  const token = getGitHubToken();
  const repo = 'vimaljayganthan/taskly-todo-app';
  const tag = 'v2.8.0-b21';
  const title = 'Taskly v2.8.0 (Build 21) — Soft 3D Clay Welcome Animation & Desktop Dashboard Polish';
  const notesFile = path.join(__dirname, '../releases/v280_notes.txt');
  const releaseNotes = fs.readFileSync(notesFile, 'utf8');

  console.log(`Checking if release ${tag} exists...`);
  const checkRes = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${tag}`, {
    headers: {
      'Authorization': `token ${token}`,
      'Accept': 'application/vnd.github+json'
    }
  });

  let releaseData;
  if (checkRes.ok) {
    releaseData = await checkRes.json();
    console.log(`Release ${tag} already exists with ID: ${releaseData.id}`);
  } else {
    console.log(`Creating GitHub release ${tag}...`);
    const createRes = await fetch(`https://api.github.com/repos/${repo}/releases`, {
      method: 'POST',
      headers: {
        'Authorization': `token ${token}`,
        'Accept': 'application/vnd.github+json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        tag_name: tag,
        target_commitish: 'main',
        name: title,
        body: releaseNotes,
        draft: false,
        prerelease: false
      })
    });

    if (!createRes.ok) {
      const errText = await createRes.text();
      throw new Error(`Failed to create release: ${createRes.status} ${errText}`);
    }
    releaseData = await createRes.json();
    console.log(`Release created successfully! ID: ${releaseData.id}, URL: ${releaseData.html_url}`);
  }

  const apkPath = path.join(__dirname, '../releases/taskly-v2.8.0.apk');
  const apkName = 'taskly-v2.8.0.apk';
  const apkBuffer = fs.readFileSync(apkPath);

  if (releaseData.assets && releaseData.assets.length > 0) {
    const existingAsset = releaseData.assets.find(a => a.name === apkName);
    if (existingAsset) {
      console.log(`Deleting existing asset ${apkName} (ID: ${existingAsset.id}) to replace cleanly...`);
      await fetch(`https://api.github.com/repos/${repo}/releases/assets/${existingAsset.id}`, {
        method: 'DELETE',
        headers: {
          'Authorization': `token ${token}`,
          'Accept': 'application/vnd.github+json'
        }
      });
    }
  }

  const uploadUrlBase = releaseData.upload_url.replace(/\{\?.*\}$/, '');
  const uploadUrl = `${uploadUrlBase}?name=${encodeURIComponent(apkName)}`;

  console.log(`Uploading ${apkName} (${apkBuffer.length} bytes) to GitHub Release...`);
  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Authorization': `token ${token}`,
      'Accept': 'application/vnd.github+json',
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(apkBuffer.length)
    },
    body: apkBuffer
  });

  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw new Error(`Failed to upload asset: ${uploadRes.status} ${errText}`);
  }

  const assetData = await uploadRes.json();
  console.log('Upload successful!');
  console.log('Asset ID:', assetData.id);
  console.log('Download URL:', assetData.browser_download_url);
  console.log('Release URL:', releaseData.html_url);
}

createRelease().catch(err => {
  console.error(err);
  process.exit(1);
});
