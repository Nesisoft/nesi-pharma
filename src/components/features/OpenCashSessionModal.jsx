import React, { useState } from 'react';
import { Modal, Input, Button } from '@/components/common';
import { DollarSign, X, AlertCircle } from 'lucide-react';
import { openCashSession } from '@/services/cashReconciliation';
import { useAuth } from '@/hooks/useAuth';
import toast from 'react-hot-toast';

export const OpenCashSessionModal = ({ isOpen, onClose, onSessionOpened, allowClose = true }) => {
  const { branchId, user } = useAuth();
  const [openingBalance, setOpeningBalance] = useState('');
  const [openingNotes, setOpeningNotes] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!openingBalance || parseFloat(openingBalance) < 0) {
      toast.error('Please enter a valid opening balance');
      return;
    }

    setIsProcessing(true);
    try {
      const session = await openCashSession({
        branchId,
        userId: user.id,
        openingBalance: parseFloat(openingBalance),
        notes: openingNotes,
      });

      toast.success('Cash session opened successfully!');
      setOpeningBalance('');
      setOpeningNotes('');

      // Call onSessionOpened which will close the modal internally
      // Don't call onClose() here to avoid redirect
      if (onSessionOpened) {
        onSessionOpened(session);
      }
    } catch (error) {
      console.error('Error opening session:', error);
      toast.error(error.message || 'Failed to open session');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleClose = () => {
    if (allowClose) {
      onClose();
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Open Cash Session"
      size="md"
      showCloseButton={allowClose}
    >
      <div className="space-y-4">
        {/* Warning Banner */}
        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
          <div className="flex gap-3">
            <AlertCircle className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
            <div>
              <h4 className="font-medium text-blue-900 mb-1">Start Your Shift</h4>
              <p className="text-sm text-blue-800">
                Open a cash session to begin selling. Count your cash drawer and enter the opening balance.
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <Input
            label="Opening Balance"
            type="number"
            step="0.01"
            min="0"
            placeholder="0.00"
            value={openingBalance}
            onChange={(e) => setOpeningBalance(e.target.value)}
            icon={DollarSign}
            required
            autoFocus
          />

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-2">
              Opening Notes (Optional)
            </label>
            <textarea
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none"
              rows="3"
              placeholder="Any notes about this session..."
              value={openingNotes}
              onChange={(e) => setOpeningNotes(e.target.value)}
            />
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t">
            {allowClose && (
              <Button
                type="button"
                variant="ghost"
                icon={X}
                onClick={handleClose}
                disabled={isProcessing}
              >
                Cancel
              </Button>
            )}
            <Button
              type="submit"
              variant="primary"
              disabled={isProcessing}
              className="min-w-[120px]"
            >
              {isProcessing ? 'Opening...' : 'Open Session'}
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  );
};

export default OpenCashSessionModal;
