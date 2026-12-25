import type { ReactNode } from 'react';
import { Icon, type IconName } from '../../ui/Icon.js';

/** A real button controlling a labelled region, so the full content stays in the page and in the accessibility tree when open. */
export function Accordion({
  id,
  icon,
  title,
  sub,
  open,
  onToggle,
  className,
  children,
}: {
  id: string;
  icon: IconName;
  title: string;
  sub?: string;
  open: boolean;
  onToggle: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={className ? `rp-acc ${className}` : 'rp-acc'}>
      <h3>
        <button
          type="button"
          className="rp-acc__btn"
          id={`${id}-btn`}
          aria-expanded={open}
          aria-controls={`${id}-panel`}
          onClick={onToggle}
        >
          <span className="rp-acc__icon">
            <Icon name={icon} />
          </span>
          <span className="rp-acc__title">
            {title}
            {sub ? <small>{sub}</small> : null}
          </span>
          <Icon name="down" className="rp-acc__chev" />
        </button>
      </h3>
      <div
        className="rp-acc__panel"
        id={`${id}-panel`}
        role="region"
        aria-labelledby={`${id}-btn`}
        hidden={!open}
      >
        {children}
      </div>
    </section>
  );
}
