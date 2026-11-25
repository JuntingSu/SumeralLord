// 原型 SVG sprite：图标 id 与原型保持一致，页面只维护一份 symbol 定义。
const SYMBOLS = `
<symbol id="i-back" viewBox="0 0 16 16"><path d="M9.8 3.2 5 8l4.8 4.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-chev" viewBox="0 0 16 16"><path d="M4.2 6.2 8 10l3.8-3.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-plus" viewBox="0 0 16 16"><path d="M8 3.2v9.6M3.2 8h9.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></symbol>
<symbol id="i-minus" viewBox="0 0 16 16"><path d="M3.2 8h9.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></symbol>
<symbol id="i-grip" viewBox="0 0 16 16" fill="currentColor"><circle cx="6" cy="4" r=".9"/><circle cx="10" cy="4" r=".9"/><circle cx="6" cy="8" r=".9"/><circle cx="10" cy="8" r=".9"/><circle cx="6" cy="12" r=".9"/><circle cx="10" cy="12" r=".9"/></symbol>
<symbol id="i-trash" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.6h10M6 4.6V3h4v1.6M4.5 4.6l.6 8.6h5.8l.6-8.6M6.7 7.1v3.6M9.3 7.1v3.6"/></symbol>
<symbol id="i-copy" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><rect x="5.6" y="5.6" width="7.8" height="7.8" rx="1.5"/><path d="M10.4 5.6V3.7A1.7 1.7 0 0 0 8.7 2H3.7A1.7 1.7 0 0 0 2 3.7v5a1.7 1.7 0 0 0 1.7 1.7h1.9"/></symbol>
<symbol id="i-search" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="7" cy="7" r="4.1"/><path d="m10.2 10.2 3.3 3.3"/></symbol>
<symbol id="i-close" viewBox="0 0 16 16"><path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></symbol>
<symbol id="i-check" viewBox="0 0 16 16"><path d="M3.2 8.4 6.5 11.7 12.9 4.9" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></symbol>
<symbol id="i-warn" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.3 14.1 13H1.9L8 2.3z"/><path d="M8 6.2v3.1M8 11.3v.1"/></symbol>
<symbol id="i-info" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="5.6"/><path d="M8 7.2v3.4M8 5.1v.1"/></symbol>
<symbol id="i-lock" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="3.2" y="7" width="9.6" height="6.6" rx="1.5"/><path d="M5.4 7V5.2a2.6 2.6 0 0 1 5.2 0V7"/></symbol>
<symbol id="i-locate" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="3.4"/><path d="M8 1.4v2.5M8 12.1v2.5M1.4 8h2.5M12.1 8h2.5"/></symbol>
<symbol id="i-tag" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.2 2.2h5.2l6.4 6.4-5.2 5.2-6.4-6.4V2.2z"/><circle cx="5.1" cy="5.1" r=".9"/></symbol>
<symbol id="i-more" viewBox="0 0 16 16" fill="currentColor"><circle cx="3.5" cy="8" r="1"/><circle cx="8" cy="8" r="1"/><circle cx="12.5" cy="8" r="1"/></symbol>
<symbol id="i-undo" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8.1a5 5 0 1 1-1.5-3.6"/><path d="M13.1 2.8v3.3H9.8"/></symbol>
<symbol id="i-redo" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.1a5 5 0 1 0 1.5-3.6"/><path d="M2.9 2.8v3.3h3.3"/></symbol>
<symbol id="i-link" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6.4 9.6 9.6 6.4M6.2 4.3l1-1a2.8 2.8 0 0 1 4 4l-1 1M9.8 11.7l-1 1a2.8 2.8 0 0 1-4-4l1-1"/></symbol>
<symbol id="i-effect" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M9.3 1.8 4 9h3.2l-.6 5.2L12.4 7H9l.7-5.2z"/></symbol>
<symbol id="i-condition" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.3 2.8h11.4L9.5 8v4.3L6.5 14V8L2.3 2.8z"/></symbol>
<symbol id="i-value" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M8 2.2 13.8 8 8 13.8 2.2 8 8 2.2z"/></symbol>
<symbol id="i-slot" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="2.3" y="2.3" width="11.4" height="11.4" rx="2.2" stroke-dasharray="2.5 2.3"/><path d="M8 5.5v5M5.5 8h5"/></symbol>
<symbol id="i-hole" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="8" cy="8" r="5.4" stroke-dasharray="2.2 2.2"/><path d="M8 5.6v4.8M5.6 8h4.8"/></symbol>
<symbol id="i-panel" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><rect x="2" y="2.6" width="12" height="10.8" rx="1.6"/><path d="M6.2 2.6v10.8"/></symbol>
<symbol id="i-grid" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3"><rect x="2.3" y="2.3" width="4.4" height="4.4" rx="1"/><rect x="9.3" y="2.3" width="4.4" height="4.4" rx="1"/><rect x="2.3" y="9.3" width="4.4" height="4.4" rx="1"/><rect x="9.3" y="9.3" width="4.4" height="4.4" rx="1"/></symbol>
<symbol id="i-layers" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M8 2 2.4 5.2 8 8.4l5.6-3.2L8 2z"/><path d="m2.4 8.4 5.6 3.2 5.6-3.2"/><path d="m2.4 11.2 5.6 3.2 5.6-3.2"/></symbol>
<symbol id="i-up" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 12.6V3.6M4.4 7.2 8 3.6l3.6 3.6"/></symbol>
<symbol id="i-down" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3.4v9M4.4 8.8 8 12.4l3.6-3.6"/></symbol>
<symbol id="i-edit" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M10.6 2.7 13.3 5.4 6.2 12.5 2.8 13.2l.7-3.4 7.1-7.1z"/><path d="M9.3 4 12 6.7"/></symbol>
<symbol id="i-image" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="2" y="3" width="12" height="10" rx="1.8"/><circle cx="5.4" cy="6.2" r="1.1"/><path d="M2.6 11.4 6 8.4l2.4 2.1 1.9-1.6 3.1 2.7"/></symbol>
<symbol id="i-save" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.6v7.1M5.2 7.3 8 10.1l2.8-2.8M2.9 12.9h10.2"/></symbol>
<symbol id="i-hex" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M8 1.6 13.5 4.8v6.4L8 14.4 2.5 11.2V4.8L8 1.6z"/></symbol>
<symbol id="i-target" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><circle cx="8" cy="8" r="4.7"/><circle cx="8" cy="8" r="1.3"/><path d="M8 1.1v2M8 12.9v2M1.1 8h2M12.9 8h2"/></symbol>
<symbol id="i-ruler" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M2.2 13.8 13.8 2.2M5 11l1.5 1.5M7.5 8.5 9 10M10 6l1.5 1.5M12.5 3.5 14 5"/></symbol>
<symbol id="i-swap" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M4.8 2.8v10.4M2.2 10.6l2.6 2.6 2.6-2.6M11.2 13.2V2.8M8.6 5.4 11.2 2.8l2.6 2.6"/></symbol>
<symbol id="i-book" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M2.8 3.4A1.4 1.4 0 0 1 4.2 2H13v12H4.2a1.4 1.4 0 0 0-1.4 1.4V3.4z"/><path d="M5.6 4.6h5M5.6 7.2h5"/></symbol>
<symbol id="i-terrain" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M2 12.8 6 5l2.6 3.6L10.6 5l3.4 7.8z"/><path d="M2 12.8h12"/></symbol>
<symbol id="i-upload" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10.8V2.4M5.2 5.2 8 2.4l2.8 2.8M2.8 10.8v2.4h10.4v-2.4"/></symbol>
<symbol id="i-eye" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M1.4 8s2.5-4.3 6.6-4.3S14.6 8 14.6 8 12.1 12.3 8 12.3 1.4 8 1.4 8z"/><circle cx="8" cy="8" r="1.8"/></symbol>
<symbol id="i-any" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><path d="M8 2v12M2.8 5l10.4 6M13.2 5 2.8 11"/></symbol>
<symbol id="i-brush" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M10.9 2.4 13.6 5.1 6.8 11.9 3.1 12.9l1-3.7 6.8-6.8z"/><path d="M9.6 3.7 12.3 6.4"/><path d="M3.1 12.9 2 14"/></symbol>
<symbol id="i-hand" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M5.4 8.2V4.1a1.1 1.1 0 0 1 2.2 0v3.4M7.6 7.4V3.1a1.1 1.1 0 0 1 2.2 0v4.3M9.8 7.6V4.3a1.1 1.1 0 0 1 2.2 0v4.9c0 2.4-1.4 4.6-3.9 4.6-2 0-3.1-1-4-2.5L2.8 9.6a1.1 1.1 0 0 1 1.9-1.1l.7 1.1"/></symbol>
<symbol id="i-pointer" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M3.6 2.2 12.2 8l-3.8.7 1.9 3.6-1.7.9-1.9-3.7-2.3 2.2L3.6 2.2z"/></symbol>
<symbol id="i-flag" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.6 14V2.4"/><path d="M3.6 3h7.9l-1.7 2.8 1.7 2.8H3.6"/></symbol>
<symbol id="i-users" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><circle cx="6.2" cy="5.6" r="2.2"/><path d="M2.4 13.2c0-2 1.7-3.4 3.8-3.4s3.8 1.4 3.8 3.4"/><path d="M10.4 3.9a2 2 0 0 1 0 3.8M11.6 9.9c1.3.4 2.2 1.5 2.2 3.3"/></symbol>
<symbol id="i-file" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M4 1.9h5.2l3.4 3.4V14H4V1.9z"/><path d="M9.2 1.9v3.4h3.4"/></symbol>
<symbol id="i-folder" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M1.9 4.2A1.3 1.3 0 0 1 3.2 2.9h3l1.4 1.6h5.2a1.3 1.3 0 0 1 1.3 1.3v6a1.3 1.3 0 0 1-1.3 1.3H3.2a1.3 1.3 0 0 1-1.3-1.3V4.2z"/></symbol>
<symbol id="i-download" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.4v7.4M5.2 7l2.8 2.8L10.8 7M2.8 12.8h10.4"/></symbol>
<symbol id="i-play" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M5.2 3.1 12.4 8l-7.2 4.9V3.1z"/></symbol>
<symbol id="i-fit" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2.4H2.4V6M10 2.4h3.6V6M6 13.6H2.4V10M10 13.6h3.6V10"/></symbol>
<symbol id="i-zoom-in" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.2 3.2M5.2 7h3.6M7 5.2v3.6"/></symbol>
<symbol id="i-zoom-out" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.2 3.2M5.2 7h3.6"/></symbol>
<symbol id="i-shield" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M8 1.9 13.2 3.6v4.3c0 3-2.2 5.1-5.2 6.2-3-1.1-5.2-3.2-5.2-6.2V3.6L8 1.9z"/></symbol>
<symbol id="i-clock" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round"><circle cx="8" cy="8" r="5.8"/><path d="M8 4.6V8l2.4 1.4"/></symbol>
<symbol id="i-spark" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M8 1.8 9.5 6l4.2 1.5L9.5 9 8 13.2 6.5 9 2.3 7.5 6.5 6 8 1.8z"/><path d="M12.8 11.6v2M11.8 12.6h2"/></symbol>
<symbol id="i-map" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"><path d="M2.2 3.6 6 2.2l4 1.4 3.8-1.4v10.2L10 13.8 6 12.4l-3.8 1.4V3.6z"/><path d="M6 2.2v10.2M10 3.6v10.2"/></symbol>
`;

export type IconName =
  | 'back' | 'chev' | 'plus' | 'minus' | 'grip' | 'trash' | 'copy' | 'search'
  | 'close' | 'check' | 'warn' | 'info' | 'lock' | 'locate' | 'tag' | 'more'
  | 'undo' | 'redo' | 'link' | 'effect' | 'condition' | 'value' | 'slot' | 'hole'
  | 'panel' | 'grid' | 'layers' | 'up' | 'down' | 'edit' | 'image' | 'save'
  | 'hex' | 'target' | 'ruler' | 'swap' | 'book' | 'terrain' | 'upload' | 'eye' | 'any'
  | 'brush' | 'hand' | 'pointer' | 'flag' | 'users' | 'file' | 'folder' | 'download' | 'play'
  | 'fit' | 'zoom-in' | 'zoom-out' | 'shield' | 'clock' | 'spark' | 'map';

export function IconSprite() {
  return (
    <svg
      width="0"
      height="0"
      style={{ position: 'absolute' }}
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: SYMBOLS }}
    />
  );
}

export function Icon({
  name,
  size = 14,
  className,
}: {
  name: IconName;
  size?: number;
  className?: string;
}) {
  return (
    <svg className={`ic${className ? ` ${className}` : ''}`} width={size} height={size} aria-hidden="true">
      <use href={`#i-${name}`} />
    </svg>
  );
}
