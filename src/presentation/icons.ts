const base = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"';

export const icons = {
  /** Brand mark: a "C" with a rising arrow. The tab icon in index.html repeats it. */
  brand: `<svg viewBox="0 0 28 28" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M18 5.3A9.5 9.5 0 1 0 22.8 17.7"/><path d="m9.5 17 3.7-3.8 2.9 2.5L23.5 8"/><path d="M19 7.8h4.7v4.7"/></svg>`,
  plus: `<svg viewBox="0 0 16 16" width="15" height="15" ${base}><path d="M8 3.5v9M3.5 8h9"/></svg>`,
  sun: `<svg viewBox="0 0 18 18" width="17" height="17" ${base}><circle cx="9" cy="9" r="3.1"/><path d="M9 1.8v1.5M9 14.7v1.5M1.8 9h1.5M14.7 9h1.5M3.9 3.9l1.1 1.1M13 13l1.1 1.1M14.1 3.9 13 5M5 13l-1.1 1.1"/></svg>`,
  moon: `<svg viewBox="0 0 18 18" width="17" height="17" ${base}><path d="M14.8 10.8A6.1 6.1 0 0 1 7.2 3.2 6.2 6.2 0 1 0 14.8 10.8Z"/></svg>`,
  monitor: `<svg viewBox="0 0 18 18" width="17" height="17" ${base}><rect x="2.2" y="3.2" width="13.6" height="9.4" rx="1.2"/><path d="M6.5 15.2h5M9 12.6v2.6"/></svg>`,
  settings: `<svg viewBox="0 0 18 18" width="17" height="17" ${base}><path d="M3 5.2h12M3 9h12M3 12.8h12"/><circle cx="6.2" cy="5.2" r="1.4" fill="currentColor" stroke="none"/><circle cx="11.8" cy="9" r="1.4" fill="currentColor" stroke="none"/><circle cx="7.6" cy="12.8" r="1.4" fill="currentColor" stroke="none"/></svg>`,
  help: `<svg viewBox="0 0 18 18" width="17" height="17" ${base}><circle cx="9" cy="9" r="6.8"/><path d="M7 7.1a2.1 2.1 0 0 1 4.1.6c0 1.4-2.1 1.8-2.1 3.1M9 12.9v.1"/></svg>`,
  refresh: `<svg viewBox="0 0 16 16" width="14" height="14" ${base}><path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.8M13.4 2.4v2.4H11"/></svg>`,
  close: `<svg viewBox="0 0 16 16" width="16" height="16" ${base}><path d="m4 4 8 8M12 4l-8 8"/></svg>`,
  mic: `<svg viewBox="0 0 18 18" width="17" height="17" ${base}><rect x="6.4" y="2" width="5.2" height="8.2" rx="2.6"/><path d="M3.8 8.6a5.2 5.2 0 0 0 10.4 0M9 13.8v2.2M6.6 16h4.8"/></svg>`,
  alert:`<svg viewBox="0 0 16 16" width="15" height="15" ${base}><circle cx="8" cy="8" r="5.6"/><path d="M8 5.2v3.4M8 10.9v.2"/></svg>`,
} as const;
