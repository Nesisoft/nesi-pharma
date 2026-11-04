import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Modal } from '../common/Modal';

describe('Modal Component', () => {
  it('renders nothing when isOpen is false', () => {
    const { container } = render(
      <Modal isOpen={false} onClose={() => {}} title="Test Modal">
        Content
      </Modal>
    );

    expect(container.firstChild).toBeNull();
  });

  it('renders content when isOpen is true', () => {
    render(
      <Modal isOpen={true} onClose={() => {}} title="Test Modal">
        Modal Content
      </Modal>
    );

    expect(screen.getByText('Test Modal')).toBeInTheDocument();
    expect(screen.getByText('Modal Content')).toBeInTheDocument();
  });

  it('renders title correctly', () => {
    render(
      <Modal isOpen={true} onClose={() => {}} title="Custom Title">
        Content
      </Modal>
    );

    expect(screen.getByText('Custom Title')).toBeInTheDocument();
  });

  it('renders children correctly', () => {
    render(
      <Modal isOpen={true} onClose={() => {}} title="Test">
        <div data-testid="child-content">Child Content</div>
      </Modal>
    );

    expect(screen.getByTestId('child-content')).toBeInTheDocument();
  });

  it('renders footer when provided', () => {
    render(
      <Modal
        isOpen={true}
        onClose={() => {}}
        title="Test"
        footer={<button>Footer Button</button>}
      >
        Content
      </Modal>
    );

    expect(screen.getByText('Footer Button')).toBeInTheDocument();
  });

  it('does not render footer section when not provided', () => {
    const { container } = render(
      <Modal isOpen={true} onClose={() => {}} title="Test">
        Content
      </Modal>
    );

    const footerSection = container.querySelector('.bg-slate-50');
    expect(footerSection).not.toBeInTheDocument();
  });

  it('calls onClose when close button is clicked', () => {
    const handleClose = vi.fn();
    render(
      <Modal isOpen={true} onClose={handleClose} title="Test">
        Content
      </Modal>
    );

    const closeButtons = screen.getAllByRole('button');
    fireEvent.click(closeButtons[0]);

    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when overlay is clicked', () => {
    const handleClose = vi.fn();
    const { container } = render(
      <Modal isOpen={true} onClose={handleClose} title="Test">
        Content
      </Modal>
    );

    const overlay = container.querySelector('.bg-slate-900');
    fireEvent.click(overlay);

    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it('applies small size styles', () => {
    const { container } = render(
      <Modal isOpen={true} onClose={() => {}} title="Test" size="sm">
        Content
      </Modal>
    );

    const modalBox = container.querySelector('.inline-block');
    expect(modalBox.className).toContain('max-w-md');
  });

  it('applies medium size styles by default', () => {
    const { container } = render(
      <Modal isOpen={true} onClose={() => {}} title="Test">
        Content
      </Modal>
    );

    const modalBox = container.querySelector('.inline-block');
    expect(modalBox.className).toContain('max-w-2xl');
  });

  it('applies large size styles', () => {
    const { container } = render(
      <Modal isOpen={true} onClose={() => {}} title="Test" size="lg">
        Content
      </Modal>
    );

    const modalBox = container.querySelector('.inline-block');
    expect(modalBox.className).toContain('max-w-4xl');
  });

  it('applies extra large size styles', () => {
    const { container } = render(
      <Modal isOpen={true} onClose={() => {}} title="Test" size="xl">
        Content
      </Modal>
    );

    const modalBox = container.querySelector('.inline-block');
    expect(modalBox.className).toContain('max-w-6xl');
  });

  it('renders with accessible structure', () => {
    render(
      <Modal isOpen={true} onClose={() => {}} title="Accessible Modal">
        Accessible Content
      </Modal>
    );

    expect(screen.getByRole('button')).toBeInTheDocument();
    expect(screen.getByText('Accessible Modal')).toBeInTheDocument();
  });
});
