#!/usr/bin/env node
// Inspect response sinks, including forwarding through local helpers. An unknown
// status is potentially a 5xx until the endpoint routes it through tracking.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import ts from 'typescript';

const args = process.argv.slice(2);
const dir = path.resolve(args.includes('--dir') ? args[args.indexOf('--dir') + 1] : 'api');
const findings = [];

function filesIn(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    if (entry.name === 'node_modules') return [];
    if (entry.isDirectory()) return filesIn(file);
    return /\.[cm]?js$/.test(entry.name) && !/\.test\.[cm]?js$/.test(entry.name) ? [file] : [];
  });
}

function inspect(file) {
  const relative = path.relative(dir, file).replaceAll('\\', '/');
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const calls = [];
  const assignments = [];
  const wrappers = [];
  const trackers = new Set();
  const declarations = new Map();
  const responders = new Set(['respond', 'jsonResponse']);
  const sharedTracker = relative === '_shared/error-events.js';
  function visit(node) {
    if (ts.isCallExpression(node)) calls.push(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) assignments.push(node);
    if (ts.isVariableDeclaration(node) && node.initializer) {
      const name = node.name.getText(source);
      const initializers = declarations.get(name) ?? [];
      initializers.push(node.initializer);
      declarations.set(name, initializers);
    }
    if (ts.isImportSpecifier(node) && node.propertyName?.text === 'respond') responders.add(node.name.text);
    if (ts.isImportDeclaration(node) && node.moduleSpecifier.text.endsWith('/error-events.js')) {
      for (const spec of node.importClause?.namedBindings?.elements ?? []) {
        if (['respondTracked', 'respondTrackedError', 'respondWithTracking'].includes((spec.propertyName ?? spec.name).text)) {
          trackers.add(spec.name.text);
        }
      }
    }
    if (ts.isFunctionLike(node)) {
      const name = node.name?.getText(source) ?? node.parent?.name?.getText(source);
      if (!sharedTracker && /^respond\w*Error$/.test(name)) wrappers.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  function report(node, reason) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    findings.push(relative + ':' + (line + 1) + ' ' + reason);
  }
  function enclosingFunction(node) {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isFunctionLike(parent)) return parent;
    }
    return null;
  }
  function safeStatus(node, seen = new Set()) {
    if (!node || seen.has(node)) return false;
    const next = new Set(seen).add(node);
    if (ts.isNumericLiteral(node)) return Number(node.text) < 500;
    if (ts.isParenthesizedExpression(node)) return safeStatus(node.expression, next);
    if (ts.isConditionalExpression(node)) return safeStatus(node.whenTrue, next) && safeStatus(node.whenFalse, next);
    if (!ts.isIdentifier(node)) return false;
    const fn = enclosingFunction(node);
    const index = fn?.parameters.findIndex(param => param.name.getText(source) === node.text) ?? -1;
    if (index >= 0 && fn.name) {
      const callers = calls.filter(call => call.expression.getText(source) === fn.name.getText(source));
      return callers.length > 0 && callers.every(call => safeStatus(call.arguments[index], next));
    }
    return safeStatus(constInitializer(node), next);
  }
  function constInitializer(identifier) {
    const matches = (declarations.get(identifier.text) ?? []).filter(init =>
      enclosingFunction(init) === enclosingFunction(identifier));
    if (matches.length === 1 && (matches[0].parent.parent.flags & ts.NodeFlags.Const)) return matches[0];
    return null;
  }
  for (const diagnostic of source.parseDiagnostics) {
    findings.push(relative + ': ' + ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
  }
  for (const fn of wrappers) {
    if (!calls.some(call => enclosingFunction(call) === fn && trackers.has(call.expression.getText(source)))) {
      report(fn, 'error wrapper must delegate to an imported tracking helper');
    }
  }
  for (const call of calls) {
    if (!responders.has(call.expression.getText(source))) continue;
    const fn = enclosingFunction(call)?.name?.getText(source);
    if (sharedTracker && ['respondWithTracking', 'respondTracked', 'sendTrackedError'].includes(fn)) continue;
    if (!safeStatus(call.arguments[1])) report(call, 'route potential 5xx through the tracking helper');
  }
  for (const assignment of assignments) {
    const target = assignment.left.getText(source);
    if (!/^(?:context|ctx)\.res(?:\.status)?$/.test(target)) continue;
    if (relative === '_shared/org-bff.js' && enclosingFunction(assignment)?.name?.text === 'respond') continue;
    let value = assignment.right;
    if (!target.endsWith('.status')) {
      if (ts.isIdentifier(value)) value = constInitializer(value);
      const property = value && ts.isObjectLiteralExpression(value)
        && [...value.properties].reverse().find(prop => ts.isSpreadAssignment(prop) || prop.name?.getText(source) === 'status');
      value = property && (property.initializer ?? property.name);
    }
    if (!safeStatus(value)) report(assignment, 'direct response can bypass error tracking');
  }
}

for (const file of filesIn(dir)) inspect(file);
for (const finding of findings) console.error(finding);
console.log('Error tracking: ' + findings.length + ' finding(s)');
if (args.includes('--strict') && findings.length) process.exitCode = 1;
