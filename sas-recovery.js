(() => {
  'use strict';
  if (!location.hash.startsWith('#sas-reset=')) return;
  try { history.replaceState(null, '', location.pathname + location.search); } catch {}
  location.replace('/sas-recovery.html');
})();
