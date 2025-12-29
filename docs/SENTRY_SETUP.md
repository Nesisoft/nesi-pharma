# Sentry Error Tracking Setup Guide

This guide explains how to set up Sentry error tracking for the Pharmacy PMS application.

## What is Sentry?

Sentry is an error tracking and performance monitoring platform that helps you identify, debug, and resolve issues in production. It provides:

- Real-time error notifications
- Detailed error context (stack traces, user info, breadcrumbs)
- Performance monitoring
- Session replay
- Release tracking

## Quick Start

### 1. Create a Sentry Account

1. Go to [https://sentry.io](https://sentry.io)
2. Sign up for a free account
3. Create a new project and select "React" as the platform

### 2. Get Your DSN

1. After creating the project, you'll see your DSN (Data Source Name)
2. It looks like: `https://examplePublicKey@o0.ingest.sentry.io/0`
3. Copy this DSN - you'll need it in the next step

### 3. Configure Environment Variables

1. Create a `.env` file in the project root (if it doesn't exist)
2. Add your Sentry DSN:

```env
VITE_SENTRY_DSN=https://your-sentry-dsn@sentry.io/project-id
```

3. Optional: Add app version for release tracking:

```env
VITE_APP_VERSION=1.0.0
```

### 4. Start the Application

That's it! Sentry is now configured and will automatically track errors.

```bash
npm run dev
```

## Features

### Automatic Error Tracking

The application automatically tracks:

- **JavaScript errors** - Caught by error boundaries
- **Unhandled promise rejections**
- **Console errors**
- **Network errors** (configurable)

### User Context

When users log in, their information is automatically attached to error reports:

- User ID
- Username
- Email
- Role

This helps you understand which users are affected by specific errors.

### Breadcrumbs

Sentry automatically captures breadcrumbs (user actions) leading up to errors:

- Navigation events
- UI clicks
- Console logs
- Network requests

### Performance Monitoring

The application tracks:

- Page load times
- Component render times
- API request duration
- User interactions

### Session Replay

When errors occur, Sentry can replay the user's session to help debug:

- 10% of all sessions are recorded
- 100% of sessions with errors are recorded

## Testing Sentry

To verify Sentry is working:

1. Open the browser console
2. Run this command to trigger a test error:

```javascript
throw new Error('Sentry test error - this is expected');
```

3. Check your Sentry dashboard - you should see the error appear within a few seconds

## Configuration Options

### Environment-Based Settings

The Sentry configuration automatically adjusts based on the environment:

- **Development**: 100% of transactions tracked, detailed console logs
- **Production**: 10% of transactions tracked (adjustable)

### Filtering Errors

Some errors are automatically filtered out:

- Browser extension errors
- Network errors in offline mode (optional)
- Third-party script errors

You can customize this in `src/utils/sentry.js`.

### Performance Tuning

For high-traffic applications, adjust the sample rates in `src/utils/sentry.js`:

```javascript
// Reduce transaction sampling
tracesSampleRate: 0.1, // 10% of transactions

// Reduce session replay sampling
sessionSampleRate: 0.05, // 5% of sessions
```

## Without Sentry (Optional)

If you don't want to use Sentry:

1. Simply don't create a `.env` file or don't set `VITE_SENTRY_DSN`
2. The app will work normally without error tracking
3. You'll see a console message: "Sentry DSN not configured. Error tracking is disabled."

## Advanced Features

### Manual Error Reporting

Use the Sentry utilities for manual error tracking:

```javascript
import { captureException, addBreadcrumb, setTag } from '@/utils/sentry';

// Capture an exception
try {
  riskyOperation();
} catch (error) {
  captureException(error, {
    tags: { feature: 'pos' },
    extra: { cartItems: 5 }
  });
}

// Add a breadcrumb
addBreadcrumb({
  message: 'User initiated checkout',
  category: 'action',
  level: 'info'
});

// Set a tag for filtering
setTag('feature', 'inventory');
```

### Using the Error Handler Hook

The `useErrorHandler` hook provides consistent error handling:

```javascript
import { useErrorHandler } from '@/hooks/useErrorHandler';

function MyComponent() {
  const { handleError, withErrorHandler } = useErrorHandler();

  const handleSubmit = withErrorHandler(
    async () => {
      await submitForm();
    },
    {
      context: 'Form Submission',
      userMessage: 'Failed to submit form'
    }
  );

  return <button onClick={handleSubmit}>Submit</button>;
}
```

## Cost Considerations

Sentry's free tier includes:

- 5,000 errors per month
- 10,000 performance transactions per month
- 50 session replays per month

For production applications with high traffic, you may need a paid plan. Consider:

- Reducing `tracesSampleRate` to lower transaction volume
- Reducing `sessionSampleRate` to lower replay volume
- Using `beforeSend` to filter out expected errors

## Privacy

Sentry captures:

- Error messages and stack traces
- User information (ID, username, email, role)
- Breadcrumbs (user actions)
- Session replays (when enabled)

Ensure this complies with your privacy policy and data protection regulations (GDPR, etc.).

To disable user context:

1. Remove the `setSentryUser` calls from `src/hooks/useAuth.jsx`

To disable session replay:

1. Remove `Sentry.replayIntegration()` from `src/utils/sentry.js`

## Troubleshooting

### Errors Not Appearing in Sentry

1. Check that `VITE_SENTRY_DSN` is set correctly in `.env`
2. Check the browser console for Sentry initialization messages
3. Verify your DSN is correct in Sentry project settings
4. Check if the error is being filtered out in `beforeSend`

### High Error Volume

1. Review and filter out expected errors in `beforeSend`
2. Add error types to `ignoreErrors` list
3. Reduce sampling rates if needed

### Performance Impact

Sentry has minimal performance impact, but for optimization:

1. Reduce `tracesSampleRate` for production
2. Disable session replay if not needed
3. Use `beforeSend` to filter errors early

## Support

For more information:

- Sentry Documentation: https://docs.sentry.io/platforms/javascript/guides/react/
- Sentry Best Practices: https://docs.sentry.io/product/sentry-basics/
