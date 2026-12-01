// TypeScript owns file watching and emission. Restart the backend as one group
// only after every project compiles, so workers never load a partial API build.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { watch } from 'node:fs';
import ts from 'typescript';

export async function stopBackend(child, timeoutMs = 10_000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  if (child.connected) child.send({ type: 'shutdown' }, () => {});
  else child.kill('SIGTERM');
  let timer;
  try {
    await Promise.race([exited, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Backend shutdown timed out')), timeoutMs);
    })]);
    if (child.exitCode !== 0 || child.signalCode !== null) throw new Error('Backend shutdown failed');
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
    throw error;
  } finally { clearTimeout(timer); }
}

export function watchBackend(projects, { onChange = () => {}, report = console.log,
  runtimeFile = 'apps/generation/local-generation-runtime.mjs', startupTimeoutMs = 30_000 } = {}) {
  const watchers = [];
  const valid = new Map();
  let children = [];
  let stopping = false;
  let timer;
  let revision = 0;
  let restarting = Promise.resolve();
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const pids = () => children.map(child => child.pid);
  const stopChildren = async () => {
    const results = await Promise.allSettled(children.map(child => stopBackend(child)));
    children = [];
    onChange(pids());
    if (results.some(result => result.status === 'rejected')) throw new Error('Backend cleanup failed');
  };
  async function restart(expectedRevision) {
    if (stopping || expectedRevision !== revision || !projects.every(project => valid.get(project.config))) return;
    await stopChildren();
    if (stopping || expectedRevision !== revision) return;
    report('Starting compiled API, dispatcher and worker.');
    const starts = projects.map(project => {
      const child = fork(project.entry, [], { env: project.env, execArgv: [],
        stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true });
      children.push(child);
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Backend startup timed out')), startupTimeoutMs);
        const onMessage = message => {
          if (message?.type === 'ready') { clearTimeout(timeout); child.off('message', onMessage); resolve(); }
        };
        child.on('message', onMessage);
        child.once('error', () => { clearTimeout(timeout); reject(new Error('Backend process could not start')); });
        child.once('exit', code => {
          clearTimeout(timeout);
          child.off('message', onMessage);
          reject(new Error('Backend exited before readiness'));
          if (!stopping && code !== 0) report('Backend exited; correct the error to rebuild and restart.');
          onChange(pids());
        });
      });
    });
    onChange(pids());
    try {
      await Promise.all(starts);
      resolveReady();
      report('Backend ready; watching TypeScript sources.');
    } catch (error) {
      await stopChildren();
      throw error;
    }
  }
  function schedule() {
    revision++;
    clearTimeout(timer);
    if (stopping || !projects.every(project => valid.get(project.config))) return;
    const expected = revision;
    timer = setTimeout(() => {
      restarting = restarting.then(() => restart(expected)).catch(error => {
        report(error.message);
        rejectReady(error);
      });
    }, 150);
  }
  for (const project of projects) {
    const host = ts.createWatchCompilerHost(project.config, {}, ts.sys,
      ts.createEmitAndSemanticDiagnosticsBuilderProgram,
      diagnostic => report(ts.formatDiagnostic(diagnostic, {
        getCanonicalFileName: file => file, getCurrentDirectory: ts.sys.getCurrentDirectory,
        getNewLine: () => ts.sys.newLine
      })),
      diagnostic => {
        // TypeScript reports the start of each compilation before emitting.
        if ([6031, 6032].includes(diagnostic.code)) { valid.set(project.config, false); schedule(); }
      });
    const emit = host.afterProgramCreate;
    host.afterProgramCreate = program => {
      emit(program);
      valid.set(project.config, ts.getPreEmitDiagnostics(program.getProgram()).length === 0);
      schedule();
    };
    watchers.push(ts.createWatchProgram(host));
  }
  if (runtimeFile) watchers.push(watch(runtimeFile, schedule));
  return {
    ready, pids,
    async close() {
      stopping = true;
      clearTimeout(timer);
      for (const watcher of watchers) watcher.close();
      await restarting;
      await stopChildren();
    }
  };
}
