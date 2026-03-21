import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Alert } from '../common/Alert';

describe('Alert Component', () => {
  it('renders message correctly', () => {
    render(<Alert message="Test message" />);

    expect(screen.getByText('Test message')).toBeInTheDocument();
  });

  it('renders title when provided', () => {
    render(<Alert title="Test Title" message="Test message" />);

    expect(screen.getByText('Test Title')).toBeInTheDocument();
    expect(screen.getByText('Test message')).toBeInTheDocument();
  });

  it('does not render title when not provided', () => {
    render(<Alert message="Test message" />);

    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('applies info type styles by default', () => {
    const { container } = render(<Alert message="Info alert" />);

    const alertDiv = container.firstChild;
    expect(alertDiv.className).toContain('bg-blue-50');
    expect(alertDiv.className).toContain('border-blue-200');
  });

  it('applies success type styles', () => {
    const { container } = render(<Alert type="success" message="Success alert" />);

    const alertDiv = container.firstChild;
    expect(alertDiv.className).toContain('bg-green-50');
    expect(alertDiv.className).toContain('border-green-200');
  });

  it('applies warning type styles', () => {
    const { container } = render(<Alert type="warning" message="Warning alert" />);

    const alertDiv = container.firstChild;
    expect(alertDiv.className).toContain('bg-orange-50');
    expect(alertDiv.className).toContain('border-orange-200');
  });

  it('applies error type styles', () => {
    const { container } = render(<Alert type="error" message="Error alert" />);

    const alertDiv = container.firstChild;
    expect(alertDiv.className).toContain('bg-red-50');
    expect(alertDiv.className).toContain('border-red-200');
  });

  it('renders close button when onClose is provided', () => {
    const handleClose = vi.fn();
    render(<Alert message="Closable alert" onClose={handleClose} />);

    const closeButton = screen.getByRole('button');
    expect(closeButton).toBeInTheDocument();
  });

  it('does not render close button when onClose is not provided', () => {
    render(<Alert message="Non-closable alert" />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('calls onClose when close button is clicked', () => {
    const handleClose = vi.fn();
    render(<Alert message="Closable alert" onClose={handleClose} />);

    fireEvent.click(screen.getByRole('button'));

    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('renders appropriate icon for each type', () => {
    const { rerender, container } = render(<Alert type="info" message="Info" />);
    let svg = container.querySelector('svg');
    expect(svg).toBeTruthy();

    rerender(<Alert type="success" message="Success" />);
    svg = container.querySelector('svg');
    expect(svg).toBeTruthy();

    rerender(<Alert type="warning" message="Warning" />);
    svg = container.querySelector('svg');
    expect(svg).toBeTruthy();

    rerender(<Alert type="error" message="Error" />);
    svg = container.querySelector('svg');
    expect(svg).toBeTruthy();
  });
});
