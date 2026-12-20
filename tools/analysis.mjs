import ts from 'typescript'
import { normalize, production } from './shared.mjs'

function walk(node, visit) {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}

function nameOf(node) {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name
  if (ts.isVariableDeclaration(node) && node.initializer &&
    (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) return node.name
}

function exported(node) {
  const owner = ts.isVariableDeclaration(node) ? node.parent.parent : ts.isMethodDeclaration(node) ? node.parent : node
  return !!owner.modifiers?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword) &&
    !node.modifiers?.some(mod => mod.kind === ts.SyntaxKind.PrivateKeyword)
}

function diagnostic(source, node, text) {
  const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
  return normalize(source.fileName) + ':' + line + ' ' + text
}

const isConst = node => ts.isVariableDeclaration(node) && !!(node.parent.flags & ts.NodeFlags.Const)
function literal(node, source, values, report) {
  if (!ts.isNumericLiteral(node) && !ts.isStringLiteral(node)) return
  const parent = node.parent
  if (isConst(parent) && parent.initializer === node) {
    const key = typeof node.text + '/' + node.getText()
    const where = diagnostic(source, node, node.getText())
    if (values.has(key)) report.duplicateConstants.push(where + ' repeats ' + values.get(key))
    else values.set(key, where)
    return
  }
  if (!ts.isNumericLiteral(node) || [0, 1, 2].includes(Number(node.text))) return
  if (source.fileName.endsWith('/constants.ts')) return
  if (ts.isPropertyAssignment(parent) && isConst(parent.parent.parent)) return
  report.magicNumbers.push(diagnostic(source, node, node.getText()))
}

function ignoreReference(node) {
  const parent = node.parent
  return ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent) ||
    ts.isPropertySignature(parent) || ts.isMethodSignature(parent) || parent.name === node &&
    (ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent) || ts.isMethodDeclaration(parent))
}

function bindContract(method, checker, declarations, entry) {
  if (!ts.isMethodDeclaration(method)) return
  for (const clause of method.parent.heritageClauses ?? []) {
    if (clause.token !== ts.SyntaxKind.ImplementsKeyword) continue
    for (const type of clause.types) {
      const signature = checker.getTypeAtLocation(type).getProperty(method.name.getText())
      for (const declaration of signature?.declarations ?? []) declarations.set(declaration, entry)
    }
  }
}

function recordUse(node, checker, declarations, kind) {
  if (!ts.isIdentifier(node) || ignoreReference(node)) return
  let symbol = checker.getSymbolAtLocation(node)
  if (ts.isShorthandPropertyAssignment(node.parent)) symbol = checker.getShorthandAssignmentValueSymbol(node.parent)
  if (symbol && (symbol.flags & ts.SymbolFlags.Alias)) symbol = checker.getAliasedSymbol(symbol)
  for (const declaration of symbol?.declarations ?? []) {
    const entry = declarations.get(declaration)
    if (entry && !declarationContains(declaration, node)) entry[kind] = true
  }
}

function declarationContains(target, node) {
  for (let parent = node.parent; parent; parent = parent.parent) if (parent === target) return true
  return false
}

export function analyze(program, isSource = production) {
  const result = { deadCode: [], testOnly: [], magicNumbers: [], duplicateConstants: [], publicFunctions: [] }
  const sources = program.getSourceFiles().filter(file => !file.isDeclarationFile && !file.fileName.includes('node_modules'))
  const checker = program.getTypeChecker()
  const declarations = new Map()
  const values = new Map()
  for (const source of sources) {
    const path = normalize(source.fileName)
    if (!isSource(path)) continue
    walk(source, node => {
      literal(node, source, values, result)
      const name = nameOf(node)
      if (!name || !ts.isIdentifier(name)) return
      const line = source.getLineAndCharacterOfPosition(name.getStart()).line + 1
      if (exported(node)) result.publicFunctions.push({ path, name: name.text, line })
      // These two symbols are invoked by Orca's plugin runtime.
      if (path === 'plugin/src/worker.ts' && ['activate', 'deactivate'].includes(name.text)) return
      const entry = { where: diagnostic(source, name, name.text) }
      declarations.set(node, entry)
      bindContract(node, checker, declarations, entry)
    })
  }
  for (const source of sources) {
    const path = normalize(source.fileName)
    const kind = isSource(path) ? 'production' : 'test'
    walk(source, node => recordUse(node, checker, declarations, kind))
  }
  for (const entry of new Set(declarations.values())) {
    if (!entry.production) result[entry.test ? 'testOnly' : 'deadCode'].push(entry.where)
  }
  return result
}

export function inspectTypes() {
  const file = 'plugin/tsconfig.json'
  const config = ts.readConfigFile(file, ts.sys.readFile)
  if (config.error) throw Error(config.error.messageText)
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, 'plugin')
  if (parsed.errors.length) throw Error(parsed.errors.map(e => e.messageText).join('\n'))
  if (!parsed.options.strict || !parsed.options.noUnusedLocals || !parsed.options.noUnusedParameters) {
    throw Error('Strict TypeScript and unused symbol checks are required')
  }
  const program = ts.createProgram([...parsed.fileNames, 'configure.mjs'], {
    ...parsed.options, allowJs: true, checkJs: true
  })
  const diagnostics = ts.getPreEmitDiagnostics(program)
  const types = diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'))
  return { ...analyze(program), types }
}
