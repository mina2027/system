import { copyFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(root, 'apps', 'pos-desktop', 'release');
const downloadDir = path.join(root, 'apps', 'web', 'public', 'downloads');
const installerName = 'pos-desktop-setup.exe';
const { version } = JSON.parse(await readFile(path.join(root, 'apps', 'pos-desktop', 'package.json'), 'utf8'));
const sourceInstaller = path.join(releaseDir, `POS-Desktop-Setup-${version}.exe`);

await mkdir(downloadDir, { recursive: true });
await copyFile(sourceInstaller, path.join(downloadDir, installerName));
console.log(`Published ${path.basename(sourceInstaller)} to apps/web/public/downloads/${installerName}`);
