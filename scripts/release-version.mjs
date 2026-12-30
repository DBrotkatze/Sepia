#!/usr/bin/env node

import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function usage() {
  console.error('usage: node scripts/release-version.mjs [--check] <version>')
  process.exit(2)
}

const args = process.argv.slice(2)
const checkOnly = args[0] === '--check'
if (checkOnly) args.shift()
if (args.length !== 1) usage()

// Release tags allow SemVer prereleases, but exclude build metadata.
function isReleaseVersion(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(value)
  if (!match) return false
  const [, major, minor, patch, prerelease] = match
  const identifiers = [major, minor, patch, ...(prerelease?.split('.') ?? [])]
  return identifiers.every(id => /^[0-9A-Za-z-]+$/.test(id) && !/^0\d+$/.test(id))
}

const version = args[0]
if (!isReleaseVersion(version)) {
  console.error(`invalid release version: ${version}`)
  process.exit(2)
}

const files = {
  cargo: path.join(root, 'backend', 'Cargo.toml'),
  package: path.join(root, 'frontend', 'package.json'),
  lock: path.join(root, 'frontend', 'package-lock.json'),
  cargoLock: path.join(root, 'backend', 'Cargo.lock'),
  readme: path.join(root, 'README.md'),
}

// Each example type is mandatory. Capture the prefix and version separately.
const examplePatterns = [
  /ghcr\.io\/lingyuins\/sepia:v/,
  /lingyuins\/sepia:/,
  /Sepia\//,
].map(prefix => new RegExp(String.raw`(${prefix.source})(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?![0-9A-Za-z_+-])`, 'g'))

function read(file) {
  return fs.readFileSync(file, 'utf8')
}

function replaceRequired(text, pattern, replacement, label) {
  if (!pattern.test(text)) throw new Error(`could not locate ${label}`)
  return text.replace(pattern, replacement)
}

function update() {
  const updates = new Map()
  let text = read(files.cargo)
  text = replaceRequired(text, /^(version\s*=\s*")[^"]+(")/m, `$1${version}$2`, 'backend/Cargo.toml version')
  updates.set(files.cargo, text)

  text = read(files.package)
  text = replaceRequired(text, /^(\s*"version"\s*:\s*")[^"]+(")/m, `$1${version}$2`, 'frontend/package.json version')
  updates.set(files.package, text)

  text = read(files.lock)
  text = replaceRequired(text, /^(\s*"version"\s*:\s*")[^"]+(")/m, `$1${version}$2`, 'package-lock root version')
  text = replaceRequired(text, /("packages"\s*:\s*\{\s*""\s*:\s*\{[\s\S]*?"version"\s*:\s*")[^"]+(")/, `$1${version}$2`, 'package-lock workspace version')
  updates.set(files.lock, text)

  text = read(files.cargoLock)
  text = replaceRequired(text, /(\[\[package\]\]\s*\nname\s*=\s*"sepia-gateway"\s*\nversion\s*=\s*")[^"]+(")/, `$1${version}$2`, 'backend/Cargo.lock package version')
  updates.set(files.cargoLock, text)

  text = read(files.readme)
  for (const pattern of examplePatterns) {
    text = text.replace(pattern, (_, prefix) => prefix + version)
  }
  updates.set(files.readme, text)

  check(file => updates.get(file))
  writeUpdates(updates)
}

function writeUpdates(updates) {
  const id = randomUUID()
  const staged = []
  const cleanup = new Set()
  try {
    // Finish all writes in the destination directories before changing any original.
    for (const [file, contents] of updates) {
      const temp = `${file}.${id}.tmp`
      const mode = fs.statSync(file).mode & 0o7777
      const fd = fs.openSync(temp, 'wx', 0o600)
      cleanup.add(temp)
      try {
        fs.writeFileSync(fd, contents)
        fs.fchmodSync(fd, mode)
        fs.fsyncSync(fd)
      } finally {
        fs.closeSync(fd)
      }
      staged.push({ file, temp, backup: `${file}.${id}.bak` })
    }

    // Hard links keep the old inodes available for rollback even on a full disk.
    for (const { file, backup } of staged) {
      fs.linkSync(file, backup)
      cleanup.add(backup)
    }
    for (const entry of staged) {
      fs.renameSync(entry.temp, entry.file)
      cleanup.delete(entry.temp)
      entry.replaced = true
    }
  } catch (error) {
    for (const { file, backup, replaced } of staged.reverse()) {
      if (!replaced) continue
      cleanup.delete(backup)
      try {
        fs.renameSync(backup, file)
      } catch (rollbackError) {
        console.error(`Could not restore ${file}, original saved at ${backup}: ${rollbackError.message}`)
      }
    }
    throw error
  } finally {
    for (const file of cleanup) {
      try {
        fs.unlinkSync(file)
      } catch (error) {
        console.error(`Could not remove ${file}: ${error.message}`)
        process.exitCode = 1
      }
    }
  }
}

function check(readText) {
  const errors = []
  const cargo = readText(files.cargo)
  if (!new RegExp(`^version\\s*=\\s*"${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'm').test(cargo)) {
    errors.push('backend/Cargo.toml')
  }

  try {
    if (JSON.parse(readText(files.package)).version !== version) errors.push('frontend/package.json')
    const lock = JSON.parse(readText(files.lock))
    if (lock.version !== version || lock.packages?.['']?.version !== version) errors.push('frontend/package-lock.json')
  } catch (error) {
    errors.push(`frontend package metadata (${error.message})`)
  }

  const cargoLock = readText(files.cargoLock)
  const packageVersion = cargoLock.match(/\[\[package\]\]\s*\nname\s*=\s*"sepia-gateway"\s*\nversion\s*=\s*"([^"]+)"/)
  if (!packageVersion || packageVersion[1] !== version) errors.push('backend/Cargo.lock')

  const readme = readText(files.readme)
  for (const pattern of examplePatterns) {
    const matches = [...readme.matchAll(pattern)]
    if (matches.length === 0 || matches.some(match => match[2] !== version)) {
      errors.push('README.md')
      break
    }
  }

  if (errors.length > 0) {
    console.error(`release version mismatch for ${version}: ${errors.join(', ')}`)
    process.exit(1)
  }
}

try {
  if (checkOnly) check(read)
  else update()
  console.log(`release metadata is synchronized at ${version}`)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
