import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyProject, DOCKER_PROJECTS } from '../scripts/development/docker-projects.mjs';

test('Docker lifecycle protects persistent local and acceptance projects', () => {
  for (const project of Object.values(DOCKER_PROJECTS)) {
    assert.deepEqual(classifyProject(project), { protected: true, disposable: false });
  }
  assert.deepEqual(classifyProject('fl-p9-offline-acceptance'), { protected: true, disposable: false });
  assert.deepEqual(classifyProject('fl-p9-cedar-recheck'), { protected: true, disposable: false });
});

test('Docker lifecycle recognizes only named disposable test resources', () => {
  for (const project of ['fl-p6-recovery-01234567-89ab-cdef-0123-456789abcdef',
    'fl-suppression-01234567-89ab-cdef-0123-456789abcdef',
    'founders-lens-m05-t02-test-01234567-89ab-cdef-0123-456789abcdef',
    'm05-e2e-01234567-89ab-cdef-0123-456789abcdef']) {
    assert.deepEqual(classifyProject(project), { protected: false, disposable: true });
  }
  assert.deepEqual(classifyProject('unrelated-user-container'), { protected: false, disposable: false });
});
