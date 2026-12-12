// Two individually verified occurrences share one bounded renewal. Keep their
// original validity independent, including the period with no approval.
const renewal = Object.freeze({
  validFrom: '2026-12-12T05:22:47Z',
  expiresAt: '2027-01-11T00:00:00Z',
});
const publishedCommits = new Set([
  '0b9452a4ae458f082819d46795604d4961b045ee',
  'd45ac4be5a6269d26f1c642f48fdf6a1f41ddb96',
]);

export function approvalWindow(original, observedAt) {
  const instant = observedAt instanceof Date ? observedAt.getTime() : NaN;
  for (const { validFrom, expiresAt } of [original, renewal]) {
    if (instant >= Date.parse(validFrom) && instant < Date.parse(expiresAt)) return { validFrom, expiresAt };
  }
  return null;
}

export function allowedHistoricalDeployment(window, commit) {
  return window.validFrom !== renewal.validFrom || publishedCommits.has(commit);
}
