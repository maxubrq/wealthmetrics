'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { fitSize } from '@/src/lib/fit-number';

/**
 * The hero number (§3.2): all digits on one line, as large as the container allows, size a
 * multiple of 8 within 48–192. Re-measured with ResizeObserver and after fonts load. No animation.
 */
export function FitNumber({ text, unit, out }: { text: string; unit: string; out?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const unitRef = useRef<HTMLSpanElement>(null);
  const [size, setSize] = useState(96);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const widthAt100 = probe.current?.getBoundingClientRect().width ?? 0;
      const unitWidth = unitRef.current?.getBoundingClientRect().width ?? 0;
      setSize(fitSize({ containerWidth: el.clientWidth, unitWidth, widthAt100 }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [text, unit]);

  return (
    <div ref={box} className="hero" style={{ position: 'relative' }}>
      <span aria-hidden style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0, overflow: 'hidden' }}>
        <span ref={probe} className="hero__num" style={{ visibility: 'hidden', fontSize: 100, lineHeight: '100px' }}>
          {text}
        </span>
      </span>
      <span className={`hero__num${out ? ' out' : ''}`} style={{ fontSize: size, lineHeight: `${size}px` }}>
        {text}
      </span>
      <span ref={unitRef} className="num unit">
        {unit}
      </span>
    </div>
  );
}
