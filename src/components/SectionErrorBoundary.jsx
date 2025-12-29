import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button, Card } from '@/components/common';

/**
 * Section Error Boundary
 * Catches errors in a specific section without crashing the entire app
 * Perfect for wrapping individual features, modals, or page sections
 */
export class SectionErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
    };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true };
  }

  componentDidCatch(error, errorInfo) {
    console.error(`Section Error (${this.props.section || 'Unknown'}):`, error, errorInfo);

    this.setState({ error });

    // Log to Sentry if available
    if (window.Sentry) {
      window.Sentry.captureException(error, {
        tags: {
          section: this.props.section || 'unknown',
          errorBoundary: 'SectionErrorBoundary',
        },
        contexts: {
          react: {
            componentStack: errorInfo.componentStack,
          },
        },
      });
    }
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      const { section = 'this section', compact = false } = this.props;

      if (compact) {
        // Compact error UI for small sections
        return (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-red-900 dark:text-red-100">
                  Error loading {section}
                </p>
                <p className="text-xs text-red-700 dark:text-red-300 mt-1">
                  {this.state.error?.message || 'An unexpected error occurred'}
                </p>
                <Button
                  size="sm"
                  variant="ghost"
                  icon={RefreshCw}
                  onClick={this.handleReset}
                  className="mt-2 text-red-600 hover:text-red-700 hover:bg-red-100"
                >
                  Retry
                </Button>
              </div>
            </div>
          </div>
        );
      }

      // Full error UI for larger sections
      return (
        <Card>
          <div className="text-center py-12 px-6">
            <div className="mx-auto w-16 h-16 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center mb-4">
              <AlertTriangle className="w-8 h-8 text-red-600 dark:text-red-400" />
            </div>
            <h3 className="text-lg font-semibold text-slate-900 dark:text-white mb-2">
              Error loading {section}
            </h3>
            <p className="text-slate-600 dark:text-slate-300 mb-4 max-w-md mx-auto">
              {this.state.error?.message || 'An unexpected error occurred while loading this content.'}
            </p>
            <Button
              variant="primary"
              icon={RefreshCw}
              onClick={this.handleReset}
            >
              Try Again
            </Button>
          </div>
        </Card>
      );
    }

    return this.props.children;
  }
}
