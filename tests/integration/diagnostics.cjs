'use strict';

class FixtureError extends Error {}

function failureSummary(error) {
  if (error instanceof FixtureError) return error.message;
  if (error?.code === 'ERR_ASSERTION') {
    const location = error.stack?.match(/(?:\/|\\)(browser\.cjs|electron\.cjs|session-layout\.cjs):(\d+):\d+/);
    return location ? `Assertion failed at ${location[1]}:${location[2]}` : 'Assertion failed';
  }
  switch (error?.code) {
    case 'ENOENT': return 'Required executable or file is missing';
    case 'EACCES':
    case 'EPERM': return 'Permission denied';
    case 'EPIPE': return 'DevTools connection closed';
    default: return 'Unexpected fixture failure';
  }
}

module.exports = { FixtureError, failureSummary };
