import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ErrorBoundary, withErrorBoundary } from '../ErrorBoundary';

// Mock the Button component
vi.mock('@/components/common', () => ({
  Button: ({ children, onClick, variant, icon }) => (
    <button onClick={onClick} data-variant={variant}>
      {children}
    </button>
  ),
}));

// Component that throws an error
const ThrowError = ({ shouldThrow = true }) => {
  if (shouldThrow) {
    throw new Error('Test error message');
  }
  return <div>No error</div>;
};

// Suppress console.error during tests
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'group').mockImplementation(() => {});
  vi.spyOn(console, 'groupEnd').mockImplementation(() => {});
});

describe('ErrorBoundary Component', () => {
  describe('Normal Operation', () => {
    it('renders children when no error', () => {
      render(
        <ErrorBoundary>
          <div>Child content</div>
        </ErrorBoundary>
      );

      expect(screen.getByText('Child content')).toBeInTheDocument();
    });
  });

  describe('Error Handling', () => {
    it('catches errors and displays fallback UI', () => {
      render(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      expect(screen.getByText('Oops! Something went wrong')).toBeInTheDocument();
    });

    it('logs error to console', () => {
      render(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      expect(console.error).toHaveBeenCalled();
    });

    it('shows Try Again button', () => {
      render(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      expect(screen.getByText('Try Again')).toBeInTheDocument();
    });

    it('shows Go to Dashboard button', () => {
      render(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      expect(screen.getByText('Go to Dashboard')).toBeInTheDocument();
    });
  });

  describe('Reset Functionality', () => {
    it('resets error state when Try Again is clicked', () => {
      let shouldThrow = true;

      const TestComponent = () => {
        if (shouldThrow) {
          throw new Error('Test error');
        }
        return <div>Recovered</div>;
      };

      render(
        <ErrorBoundary>
          <TestComponent />
        </ErrorBoundary>
      );

      expect(screen.getByText('Oops! Something went wrong')).toBeInTheDocument();

      // Fix the error condition
      shouldThrow = false;

      // Click Try Again
      fireEvent.click(screen.getByText('Try Again'));

      expect(screen.getByText('Recovered')).toBeInTheDocument();
    });

    it('goes to the dashboard route inside the app when Go to Dashboard is clicked', () => {
      let shouldThrow = true;
      const TestComponent = () => {
        if (shouldThrow) {
          throw new Error('Test error');
        }
        return <div>Dashboard</div>;
      };
      window.location.hash = '#/pos';

      render(
        <ErrorBoundary>
          <TestComponent />
        </ErrorBoundary>
      );
      shouldThrow = false;
      fireEvent.click(screen.getByText('Go to Dashboard'));

      // HashRouter route, not a page load of '/' (which leaves the app under file://)
      expect(window.location.hash).toBe('#/');
      expect(window.location.pathname).toBe('/');
      expect(screen.getByText('Dashboard')).toBeInTheDocument();
    });
  });

  describe('Custom Fallback', () => {
    it('renders custom fallback when provided', () => {
      const CustomFallback = ({ error, reset }) => (
        <div>
          <span>Custom error: {error?.message || 'Unknown'}</span>
          <button onClick={reset}>Custom Reset</button>
        </div>
      );

      render(
        <ErrorBoundary fallback={CustomFallback}>
          <ThrowError />
        </ErrorBoundary>
      );

      // The fallback should be rendered
      expect(screen.getByText('Custom Reset')).toBeInTheDocument();
    });
  });

  describe('Error Count', () => {
    it('shows Reload Page button after multiple errors', () => {
      const { rerender } = render(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      // First error
      expect(screen.queryByText('Reload Page')).not.toBeInTheDocument();

      // Reset and trigger more errors to increment count
      fireEvent.click(screen.getByText('Try Again'));

      rerender(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      fireEvent.click(screen.getByText('Try Again'));

      rerender(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      fireEvent.click(screen.getByText('Try Again'));

      rerender(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      // After 3+ errors, should show reload button
      expect(screen.getByText('Reload Page')).toBeInTheDocument();
    });

    it('shows different message after multiple errors', () => {
      const { rerender } = render(
        <ErrorBoundary>
          <ThrowError />
        </ErrorBoundary>
      );

      // Simulate multiple errors
      for (let i = 0; i < 3; i++) {
        fireEvent.click(screen.getByText('Try Again'));
        rerender(
          <ErrorBoundary>
            <ThrowError />
          </ErrorBoundary>
        );
      }

      expect(
        screen.getByText(/This error keeps happening/)
      ).toBeInTheDocument();
    });
  });

  describe('Show Details', () => {
    it('shows error details when showDetails is true', () => {
      render(
        <ErrorBoundary showDetails>
          <ThrowError />
        </ErrorBoundary>
      );

      expect(screen.getByText('Error Details:')).toBeInTheDocument();
      expect(screen.getByText(/Test error message/)).toBeInTheDocument();
    });
  });
});

describe('withErrorBoundary HOC', () => {
  it('wraps component with error boundary', () => {
    const MyComponent = () => <div>My Component</div>;
    const WrappedComponent = withErrorBoundary(MyComponent);

    render(<WrappedComponent />);

    expect(screen.getByText('My Component')).toBeInTheDocument();
  });

  it('catches errors in wrapped component', () => {
    const WrappedThrowError = withErrorBoundary(ThrowError);

    render(<WrappedThrowError />);

    expect(screen.getByText('Oops! Something went wrong')).toBeInTheDocument();
  });

  it('passes error boundary props', () => {
    const CustomFallback = () => <div>Custom HOC Fallback</div>;
    const WrappedThrowError = withErrorBoundary(ThrowError, {
      fallback: CustomFallback,
    });

    render(<WrappedThrowError />);

    expect(screen.getByText('Custom HOC Fallback')).toBeInTheDocument();
  });

  it('sets correct displayName', () => {
    const MyComponent = () => <div>Test</div>;
    MyComponent.displayName = 'MyComponent';

    const WrappedComponent = withErrorBoundary(MyComponent);

    expect(WrappedComponent.displayName).toBe('withErrorBoundary(MyComponent)');
  });

  it('uses component name when displayName is not set', () => {
    function NamedComponent() {
      return <div>Test</div>;
    }

    const WrappedComponent = withErrorBoundary(NamedComponent);

    expect(WrappedComponent.displayName).toBe('withErrorBoundary(NamedComponent)');
  });
});
