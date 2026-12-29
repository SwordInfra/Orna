// A burst of storage events should invalidate one snapshot, not queue a
// separate full read for every notification. Never delay the first paint.
export function coalesceRefresh(read) {
  let active, pending = false;
  async function run() {
    try {
      do {
        pending = false;
        try { await read(); }
        catch (error) { if (!pending) throw error; }
      } while (pending);
    } finally { active = undefined; }
  }
  return () => {
    pending = true;
    return active ??= run();
  };
}

// The popup has a single scrolling <main>. Keep the scrollbar for the full
// list while mounting only nearby groups. Once visited, keep the measured
// height (a long translated label can wrap onto a second line).
const GROUP_SIZE = 10;
const ROW_HEIGHT = 71; // Matches .popup .compact-record in popup-records.css.

export function mountPopupRecords(list, books, buildRow, releaseRow) {
  const doc = list.ownerDocument;
  const main = list.closest('main');
  const groups = [];
  const visible = new Set();
  let disposed = false;

  function mount(group) {
    if (!group || group.firstElementChild) return;
    const start = Number(group.dataset.start);
    group.style.height = '';
    for (const book of books.slice(start, start + GROUP_SIZE)) group.append(buildRow(book));
  }
  function unmount(group) {
    if (!group.firstElementChild || visible.has(group) || group.contains(doc.activeElement) ||
        group.querySelector('details[open], [data-editing="true"]')) return;
    group.style.height = group.offsetHeight + 'px';
    for (const row of group.children) releaseRow(row);
    group.replaceChildren();
  }
  const observer = new IntersectionObserver(entries => {
    if (disposed) return;
    // A jump to the end may expose taller rows for the first time.
    // Preserve the user's bottom position across those measurements.
    const atBottom = main.scrollTop > 0 && main.scrollHeight - main.scrollTop - main.clientHeight <= 2;
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting) {
        visible.add(target);
        mount(target);
      } else {
        visible.delete(target);
        unmount(target);
      }
    }
    if (atBottom) main.scrollTop = main.scrollHeight;
  }, {root:main, rootMargin:'160px 0px'});

  // Tab and Shift+Tab can cross a group boundary before the next observer
  // callback. Prepare adjacent controls without replacing the focused row.
  function prepareFocus(event) {
    const row = event.target.closest('.compact-record');
    if (row) {
      const group = row.parentElement;
      if (row === group.lastElementChild) mount(group.nextElementSibling);
      if (row === group.firstElementChild) mount(group.previousElementSibling);
    } else if (event.target.id === 'open-all') mount(groups.at(-1));
    else if (event.target.closest('#reading-views')) mount(groups[0]);
  }
  function releaseFocus(event) {
    const group = event.target.closest('[data-start]');
    // Chromium can flush microtasks before focusin. Keep a just-mounted
    // group alive when the next control is in it, even before observation.
    if (group && !group.contains(event.relatedTarget))
      queueMicrotask(() => { if (!disposed) unmount(group); });
  }
  for (let start = 0; start < books.length; start += GROUP_SIZE) {
    const group = doc.createElement('div');
    group.dataset.start = String(start);
    group.style.height = Math.min(GROUP_SIZE, books.length - start) * ROW_HEIGHT + 'px';
    groups.push(group);
    observer.observe(group);
  }
  list.replaceChildren(...groups);
  if (main.scrollTop < GROUP_SIZE * ROW_HEIGHT) mount(groups[0]);
  main.addEventListener('focusin', prepareFocus);
  main.addEventListener('focusout', releaseFocus);
  return () => {
    disposed = true;
    observer.disconnect();
    main.removeEventListener('focusin', prepareFocus);
    main.removeEventListener('focusout', releaseFocus);
    for (const row of list.querySelectorAll('.compact-record')) releaseRow(row);
    list.replaceChildren();
  };
}
