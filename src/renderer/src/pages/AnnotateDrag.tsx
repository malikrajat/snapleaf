/** Click-through feedback shown while a live-annotation toolbar is dragged across displays. */
export function AnnotateDragPage() {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '100%',
        height: '100%',
        pointerEvents: 'none'
      }}
    >
      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          height: 34,
          padding: '0 12px',
          color: '#f4f7fb',
          font: '600 12px system-ui, -apple-system, "Segoe UI", sans-serif',
          background: 'rgba(18, 20, 24, 0.9)',
          border: '1px dashed rgba(98, 183, 255, 0.9)',
          borderRadius: 999,
          boxShadow: '0 10px 30px rgba(0, 0, 0, 0.4)',
          backdropFilter: 'blur(14px)'
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#9ed1ff"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m9 11-6 6v3h9l3-3" />
          <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
        </svg>
        <span>Move annotation</span>
      </div>
    </div>
  );
}
