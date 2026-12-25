import { Component, type ReactNode } from 'react';
import '../finance/finance.css';

/**
 * Shows a plain recovery screen when rendering fails. Nothing from the error is shown: a message or stack can carry
 * record data. It clears itself when `resetKey` changes, so ordinary navigation leaves the failed screen behind.
 */
export class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidUpdate(previous: { resetKey?: string }, before: { failed: boolean }) {
    // Only a failure that was already on screen is cleared, so a screen that fails on arrival is not retried in a loop.
    if (before.failed && this.state.failed && previous.resetKey !== this.props.resetKey) {
      this.retry();
    }
  }

  retry = () => this.setState({ failed: false });

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="fin-card error-recovery" role="alert" aria-labelledby="error-title">
        <h1 id="error-title">This screen could not be shown</h1>
        <p>
          Something went wrong while displaying it. Try again, or go back to the dashboard. If you
          were saving something, check the record before doing it again.
        </p>
        <div className="error-recovery-actions">
          <button type="button" className="primary-button" onClick={this.retry}>
            Try again
          </button>
          <a
            className="outline-button"
            href="#overview"
            // Already on the dashboard: the address will not change, so retry here.
            onClick={() => window.location.hash === '#overview' && this.retry()}
          >
            Go to dashboard
          </a>
        </div>
      </section>
    );
  }
}
