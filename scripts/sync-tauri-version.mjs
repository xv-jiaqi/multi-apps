#!/usr/bin/env node
/**
 * Item 30 (CH-303): keep the Tauri desktop version in sync with a semver git tag.
 *
 *   node scripts/sync-tauri-version.mjs v0.1.0           # write the version
 *   node scripts/sync-tauri-version.mjs --check v0.1.0   # exit 1 if any file differs
 *
 * Files: apps/cardhub/native/package.json, src-tauri/tauri.conf.json,
 * src-tauri/Cargo.toml ([package] version only) and src-tauri/Cargo.lock (the
 * cardhub package entry). Only the version value is rewritten; formatting stays.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// semver.org recommended regex, without build metadata ambiguity.
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export function parseVersionTag(tag) {
  if (typeof tag !== 'string') return undefined;
  const version = tag.startsWith('v') ? tag.slice(1) : tag;
  return SEMVER.test(version) ? version : undefined;
}

function jsonVersion(text) {
  const match = /^(\s*"version"\s*:\s*")([^"]*)(")/m.exec(text);
  return match ? { value: match[2], match } : undefined;
}

function replaceJsonVersion(text, version) {
  const found = jsonVersion(text);
  if (!found) throw new Error('no top-level "version" field');
  const { match } = found;
  return (
    text.slice(0, match.index) +
    match[1] +
    version +
    match[3] +
    text.slice(match.index + match[0].length)
  );
}

/** Finds `version = "..."` inside the [package] table only. */
function cargoPackageVersion(text) {
  const lines = text.split('\n');
  let inPackage = false;
  for (let i = 0; i < lines.length; i += 1) {
    // Windows checkouts use CRLF; compare without the trailing \r and keep it on rewrite.
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(lines[i].replace(/\r$/, ''));
    if (header) {
      inPackage = header[1].trim() === 'package';
      continue;
    }
    if (!inPackage) continue;
    const match = /^(\s*version\s*=\s*")([^"]*)(".*?)(\r?)$/.exec(lines[i]);
    if (match) return { value: match[2], line: i, match };
  }
  return undefined;
}

function replaceCargoPackageVersion(text, version) {
  const found = cargoPackageVersion(text);
  if (!found) throw new Error('no [package] version in Cargo.toml');
  const lines = text.split('\n');
  const { match } = found;
  lines[found.line] = match[1] + version + match[3] + match[4];
  return lines.join('\n');
}

/** Finds the `version` of the [[package]] entry named `name` in Cargo.lock. */
function cargoLockVersion(text, name) {
  const blocks = text.split(/(?=^\[\[package\]\]\s*$)/m);
  let offset = 0;
  for (const block of blocks) {
    const nameMatch = /^name = "([^"]*)"$/m.exec(block);
    if (nameMatch && nameMatch[1] === name) {
      const versionMatch = /^(version = ")([^"]*)(")$/m.exec(block);
      if (!versionMatch) return undefined;
      return { value: versionMatch[2], start: offset + versionMatch.index, match: versionMatch };
    }
    offset += block.length;
  }
  return undefined;
}

function replaceCargoLockVersion(text, name, version) {
  const found = cargoLockVersion(text, name);
  if (!found) throw new Error('no [[package]] ' + name + ' in Cargo.lock');
  const { match } = found;
  return (
    text.slice(0, found.start) +
    match[1] +
    version +
    match[3] +
    text.slice(found.start + match[0].length)
  );
}

export function versionFiles(root = repoRoot) {
  const native = path.join(root, 'apps/cardhub/native');
  return [
    {
      file: path.join(native, 'package.json'),
      read: (t) => jsonVersion(t)?.value,
      write: replaceJsonVersion,
    },
    {
      file: path.join(native, 'src-tauri/tauri.conf.json'),
      read: (t) => jsonVersion(t)?.value,
      write: replaceJsonVersion,
    },
    {
      file: path.join(native, 'src-tauri/Cargo.toml'),
      read: (t) => cargoPackageVersion(t)?.value,
      write: replaceCargoPackageVersion,
    },
    {
      file: path.join(native, 'src-tauri/Cargo.lock'),
      read: (t) => cargoLockVersion(t, 'cardhub')?.value,
      write: (t, v) => replaceCargoLockVersion(t, 'cardhub', v),
    },
  ];
}

export function readVersions(root = repoRoot) {
  return versionFiles(root).map((entry) => ({
    file: path.relative(root, entry.file),
    version: entry.read(readFileSync(entry.file, 'utf8')),
  }));
}

export function writeVersions(version, root = repoRoot) {
  for (const entry of versionFiles(root)) {
    const text = readFileSync(entry.file, 'utf8');
    const next = entry.write(text, version);
    if (next !== text) writeFileSync(entry.file, next);
  }
}

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const tags = args.filter((arg) => arg !== '--check');
  const rootIndex = tags.indexOf('--root');
  let root = repoRoot;
  if (rootIndex >= 0) {
    root = path.resolve(tags[rootIndex + 1]);
    tags.splice(rootIndex, 2);
  }
  if (tags.length !== 1) {
    console.error('usage: node scripts/sync-tauri-version.mjs [--check] <semver tag>');
    process.exit(2);
  }
  const version = parseVersionTag(tags[0]);
  if (!version) {
    console.error('sync-tauri-version: not a semver tag: ' + tags[0]);
    process.exit(1);
  }
  if (check) {
    const mismatches = readVersions(root).filter((entry) => entry.version !== version);
    for (const entry of mismatches) {
      console.error(
        'sync-tauri-version: ' +
          entry.file +
          ' has version ' +
          entry.version +
          ', expected ' +
          version,
      );
    }
    if (mismatches.length) process.exit(1);
    console.log('sync-tauri-version: ok (' + version + ')');
    return;
  }
  writeVersions(version, root);
  console.log('sync-tauri-version: wrote ' + version);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
