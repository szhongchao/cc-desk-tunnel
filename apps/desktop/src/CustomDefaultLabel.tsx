// [custom] The name of the default model on the model button, in its short form when the whole does not fit.
import { useLayoutEffect, useRef } from 'react';
import { shortLabel } from './CustomDefaultModel.ts';

export default function CustomDefaultLabel({ label }: { label: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const span = ref.current!;
    // Written straight into the element: whether the whole fits is only known once it is there.
    const fit = () => {
      span.textContent = label;
      const short = span.scrollWidth > span.clientWidth;
      if (short) span.textContent = shortLabel(label);
      span.title = short ? label : '';
    };
    fit();
    // The room changes with the row and with what stands beside the button in it.
    const observer = new ResizeObserver(fit);
    const controls = span.closest('.composer-controls');
    if (controls) observer.observe(controls);
    if (controls?.parentElement) observer.observe(controls.parentElement);
    return () => observer.disconnect();
  }, [label]);
  return <span ref={ref} />;
}
