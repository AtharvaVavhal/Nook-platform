import type { ReactNode } from 'react';

export function PageHead({
  title,
  action,
  id,
  as: Heading = 'h2',
  leading,
}: {
  title: string;
  action?: ReactNode;
  id?: string;
  /** The heading level. `h2` for the many screens that sit under a shell title; `h1` where the screen is the page. */
  as?: 'h1' | 'h2';
  /** Something shown before the heading, such as a resident's photograph. */
  leading?: ReactNode;
}) {
  return (
    <div className="fin-card-head">
      {leading}
      <Heading id={id}>{title}</Heading>
      {action}
    </div>
  );
}
