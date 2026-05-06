// scripts/convert-imports.js
import { readFileSync, writeFileSync, existsSync, statSync } from 'fs'
import { glob } from 'glob'
import { dirname, join, sep } from 'path'

// Configuration
const CONFIG = {
  dryRun: process.argv.includes('--dry-run'),
  verbose: process.argv.includes('--verbose'),
  ignorePatterns: [
    'node_modules/**',
    'scripts/**',
    'dist/**',
    'build/**',
    '.next/**',
    'coverage/**'
  ]
}

const files = glob.sync('**/*.js', { ignore: CONFIG.ignorePatterns })
const changes = []

console.log(`🔍 Found ${files.length} files to process`)
console.log(`Mode: ${CONFIG.dryRun ? '🔍 DRY RUN' : '✍️  WRITE'}\n`)

function addJsExtension(importPath, fromFile) {
  if (/\.(js|mjs|cjs|json)$/.test(importPath)) {
    return { path: importPath, changed: false }
  }

  const fileDir = dirname(fromFile)
  let absolutePath

  if (importPath.startsWith('./') || importPath.startsWith('../')) {
    absolutePath = join(fileDir, importPath)
  } else if (importPath.startsWith('@/')) {
    absolutePath = join(process.cwd(), importPath.replace('@/', ''))
  } else {
    return { path: importPath, changed: false }
  }

  if (existsSync(absolutePath)) {
    try {
      const stats = statSync(absolutePath)

      if (stats.isDirectory()) {
        if (existsSync(join(absolutePath, 'index.js'))) {
          return { path: importPath + '/index.js', changed: true }
        } else if (existsSync(join(absolutePath, 'index.mjs'))) {
          return { path: importPath + '/index.mjs', changed: true }
        } else {
          return { path: importPath + '/index.js', changed: true, warning: 'No index file found' }
        }
      } else {
        return { path: importPath + '.js', changed: true }
      }
    } catch (e) {
      return { path: importPath + '.js', changed: true }
    }
  } else if (existsSync(absolutePath + '.js')) {
    return { path: importPath + '.js', changed: true }
  } else if (existsSync(absolutePath + '.mjs')) {
    return { path: importPath + '.mjs', changed: true }
  } else {
    return { path: importPath + '.js', changed: true, warning: 'File not found' }
  }
}

function convertToRelative(importPath, fromFile) {
  const depth = fromFile.split(sep).length - 1
  const prefix = depth > 0 ? '../'.repeat(depth) : './'
  return prefix + importPath
}

files.forEach(file => {
  const originalContent = readFileSync(file, 'utf8')
  let content = originalContent
  const fileChanges = []

  const importRegex = /(?:from|import)\s+['"]([^'"]+)['"]/g

  content = content.replace(importRegex, (match, importPath) => {
    let newPath = importPath
    let changeType = []

    // Convert @/ to relative
    if (importPath.startsWith('@/')) {
      const cleanPath = importPath.replace('@/', '')
      newPath = convertToRelative(cleanPath, file)
      changeType.push('converted @/')
    }

    // Add .js extension
    if (newPath.startsWith('./') || newPath.startsWith('../')) {
      const result = addJsExtension(newPath, file)
      if (result.changed) {
        newPath = result.path
        changeType.push('added .js')
        if (result.warning && CONFIG.verbose) {
          console.warn(`  ⚠️  ${file}: ${result.warning} for ${importPath}`)
        }
      }
    }

    if (changeType.length > 0) {
      fileChanges.push({
        from: importPath,
        to: newPath,
        type: changeType.join(', ')
      })

      if (match.startsWith('from')) {
        return `from '${newPath}'`
      } else {
        return `import '${newPath}'`
      }
    }

    return match
  })

  if (fileChanges.length > 0) {
    changes.push({ file, changes: fileChanges })

    if (!CONFIG.dryRun) {
      writeFileSync(file, content)
    }

    console.log(`${CONFIG.dryRun ? '🔍' : '✅'} ${file}`)
    if (CONFIG.verbose) {
      fileChanges.forEach(({ from, to, type }) => {
        console.log(`     ${from} → ${to} (${type})`)
      })
    }
  }
})

console.log(`\n📊 Summary:`)
console.log(`   Files with changes: ${changes.length}`)
console.log(`   Total imports modified: ${changes.reduce((sum, f) => sum + f.changes.length, 0)}`)

if (CONFIG.dryRun) {
  console.log(`\n🔍 DRY RUN: No files were modified`)
  console.log(`💡 Run without --dry-run to apply changes`)
  console.log(`💡 Add --verbose to see all changes`)
}

console.log(`\n✅ Done!`)