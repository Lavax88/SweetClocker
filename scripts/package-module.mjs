#!/usr/bin/env node
/**
 * Single-source cross-platform packager for the SweetClocker root module.
 * Reads version from module.prop, validates required runtime/WebUI artifacts,
 * excludes legacy removed shell scripts, and produces SweetClocker-<version>.zip.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveRootDir() {
  const rootArgIdx = process.argv.indexOf('--root');
  if (rootArgIdx !== -1 && process.argv[rootArgIdx + 1]) {
    return path.resolve(process.argv[rootArgIdx + 1]);
  }
  if (process.env.SWEETCLOCKER_ROOT) {
    return path.resolve(process.env.SWEETCLOCKER_ROOT);
  }
  return path.resolve(__dirname, '..');
}

const REQUIRED_FILES = [
  'module.prop',
  'bin/arm64-v8a/scctl',
  'service.sh',
  'post-fs-data.sh',
  'customize.sh',
  'hotinstall.sh',
  'uninstall.sh',
  'changelog.md',
  'update.json',
];

const REQUIRED_WEBROOT_PATHS = [
  'webroot',
  'webroot/index.html',
  'webroot/assets',
];

const EXCLUDED_LEGACY_SCRIPTS = [
  'sweetspot-apply.sh',
  'telemetry.sh',
];

function readModuleVersion(rootDir) {
  const modulePropPath = path.join(rootDir, 'module.prop');
  if (!fs.existsSync(modulePropPath)) {
    throw new Error(`Missing required file: ${modulePropPath}`);
  }
  const content = fs.readFileSync(modulePropPath, 'utf8');
  const match = content.match(/^version=(.+)$/m);
  if (!match || !match[1].trim()) {
    throw new Error('Could not parse version=<ver> from module.prop');
  }
  return match[1].trim();
}

function validateInputs(rootDir) {
  const missing = [];

  for (const relPath of REQUIRED_FILES) {
    const fullPath = path.join(rootDir, relPath);
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      missing.push(relPath);
    } else if (fs.statSync(fullPath).size === 0) {
      missing.push(`${relPath} (empty file)`);
    }
  }

  for (const relPath of REQUIRED_WEBROOT_PATHS) {
    const fullPath = path.join(rootDir, relPath);
    if (!fs.existsSync(fullPath)) {
      missing.push(relPath);
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Cannot package SweetClocker module; missing required artifacts:\n  - ${missing.join('\n  - ')}`
    );
  }

  for (const legacy of EXCLUDED_LEGACY_SCRIPTS) {
    if (fs.existsSync(path.join(rootDir, legacy))) {
      console.warn(`[package-module] Warning: legacy script ${legacy} exists in workspace; it will NOT be packaged.`);
    }
  }
}

function createZip(rootDir, zipName, entries) {
  const zipPath = path.join(rootDir, zipName);
  if (fs.existsSync(zipPath)) {
    fs.rmSync(zipPath, { force: true });
  }

  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-a', '-c', '-f', zipName, ...entries], {
      cwd: rootDir,
      stdio: 'inherit',
    });
  } else {
    execFileSync(
      'zip',
      ['-r', '-9', zipName, ...entries, '-x', 'webroot/.git*', 'webroot/*~', '**/.DS_Store'],
      {
        cwd: rootDir,
        stdio: 'inherit',
      }
    );
  }

  if (!fs.existsSync(zipPath)) {
    throw new Error(`Expected output archive was not created: ${zipPath}`);
  }
  return zipPath;
}

function main() {
  const rootDir = resolveRootDir();
  const version = readModuleVersion(rootDir);
  validateInputs(rootDir);

  const packageEntries = [
    ...REQUIRED_FILES,
    'webroot',
  ].filter((entry) => !EXCLUDED_LEGACY_SCRIPTS.includes(entry));

  const zipName = `SweetClocker-${version}.zip`;
  console.log(`==> Packaging ${zipName}...`);
  const zipPath = createZip(rootDir, zipName, packageEntries);
  const stats = fs.statSync(zipPath);
  const sizeKb = (stats.size / 1024).toFixed(1);
  console.log(`==> Flashable module package ready: ${zipName} (${sizeKb} KiB)`);
}

main();
