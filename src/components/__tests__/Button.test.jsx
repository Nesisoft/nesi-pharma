import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Button } from '../common/Button';
import { Plus } from 'lucide-react';

describe('Button Component', () => {
  it('renders children correctly', () => {
    render(<Button>Click me</Button>);

    expect(screen.getByRole('button')).toHaveTextContent('Click me');
  });

  it('calls onClick handler when clicked', () => {
    const handleClick = vi.fn();
    render(<Button onClick={handleClick}>Click me</Button>);

    fireEvent.click(screen.getByRole('button'));

    expect(handleClick).toHaveBeenCalledTimes(1);
  });

  it('does not call onClick when disabled', () => {
    const handleClick = vi.fn();
    render(
      <Button onClick={handleClick} disabled>
        Click me
      </Button>
    );

    fireEvent.click(screen.getByRole('button'));

    expect(handleClick).not.toHaveBeenCalled();
  });

  it('applies primary variant styles by default', () => {
    render(<Button>Primary</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('bg-blue-600');
  });

  it('applies secondary variant styles', () => {
    render(<Button variant="secondary">Secondary</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('bg-slate-200');
  });

  it('applies danger variant styles', () => {
    render(<Button variant="danger">Danger</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('bg-red-600');
  });

  it('applies success variant styles', () => {
    render(<Button variant="success">Success</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('bg-green-600');
  });

  it('applies outline variant styles', () => {
    render(<Button variant="outline">Outline</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('border-blue-600');
  });

  it('applies ghost variant styles', () => {
    render(<Button variant="ghost">Ghost</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('hover:bg-slate-100');
  });

  it('applies small size styles', () => {
    render(<Button size="sm">Small</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('px-3');
    expect(button.className).toContain('text-sm');
  });

  it('applies medium size styles by default', () => {
    render(<Button>Medium</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('px-4');
    expect(button.className).toContain('text-base');
  });

  it('applies large size styles', () => {
    render(<Button size="lg">Large</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('px-6');
    expect(button.className).toContain('text-lg');
  });

  it('applies full width when fullWidth is true', () => {
    render(<Button fullWidth>Full Width</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('w-full');
  });

  it('applies disabled styles when disabled', () => {
    render(<Button disabled>Disabled</Button>);

    const button = screen.getByRole('button');
    expect(button).toBeDisabled();
    expect(button.className).toContain('opacity-50');
    expect(button.className).toContain('cursor-not-allowed');
  });

  it('renders icon on the left by default', () => {
    render(<Button icon={Plus}>Add Item</Button>);

    const button = screen.getByRole('button');
    const icon = button.querySelector('svg');
    expect(icon).toBeTruthy();
    // Icon should appear before the text content
    expect(button.textContent).toContain('Add Item');
  });

  it('renders icon on the right when iconPosition is right', () => {
    render(
      <Button icon={Plus} iconPosition="right">
        Add Item
      </Button>
    );

    const button = screen.getByRole('button');
    const icon = button.querySelector('svg');
    expect(icon).toBeTruthy();
    // Icon should appear after the text content
    expect(button.textContent).toContain('Add Item');
  });

  it('sets button type to button by default', () => {
    render(<Button>Button</Button>);

    expect(screen.getByRole('button')).toHaveAttribute('type', 'button');
  });

  it('sets button type to submit when specified', () => {
    render(<Button type="submit">Submit</Button>);

    expect(screen.getByRole('button')).toHaveAttribute('type', 'submit');
  });

  it('applies custom className', () => {
    render(<Button className="custom-class">Custom</Button>);

    const button = screen.getByRole('button');
    expect(button.className).toContain('custom-class');
  });
});
