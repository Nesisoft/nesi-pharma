import React, { useCallback, useEffect, useId, useState } from 'react';
import { Loader2, Lock, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { Button } from '@/components/common';
import { getBranch, setBranchCode } from '@/services/branches';
import { BRANCH_CODE_MAX_LENGTH, branchCodeProblem, normalizeBranchCode } from '@/utils/branchCodes';

const year = () => new Date().getFullYear();
const HEADING = 'block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5';

/**
 * Settings > Pharmacy Info: this branch's code for its document numbers
 * (owner's decisions, 2026-12-04; backend/src/constants/branchCodes.js).
 * Optional: once saved, new numbers carry it (SL-ACC-2026-0001). Adurofie
 * suggests one from the branch's name; an administrator can change it until
 * a number carries it, then it stays (the server checks both).
 */
export function BranchCodeSetting({ branchId, canEdit }) {
  const [branch, setBranch] = useState(undefined);
  const [code, setCode] = useState('');
  const [saving, setSaving] = useState(false);
  const inputId = useId();

  const show = useCallback((row) => {
    setBranch(row);
    setCode(row?.code || row?.suggested_code || '');
  }, []);

  useEffect(() => {
    if (!branchId) return;
    let current = true;
    getBranch(branchId)
      .then((row) => current && show(row))
      .catch(() => current && setBranch(null));
    return () => {
      current = false;
    };
  }, [branchId, show]);

  if (!branchId || branch === null) return null;
  if (branch === undefined) {
    return (
      <div data-testid="branch-code-setting" className="flex items-center gap-2 text-sm text-slate-500">
        <Loader2 className="w-4 h-4 animate-spin" /> Loading the branch code...
      </div>
    );
  }

  const typed = normalizeBranchCode(code);
  const problem = branchCodeProblem(typed);
  const saved = branch.code || null;
  const editable = canEdit && !branch.code_fixed;
  const heading = (
    <>
      Branch Code <span className="font-normal text-slate-500">({branch.name})</span>
    </>
  );
  const example = (value) => (value ? `SL-${value}-${year()}-0001` : `SL-${year()}-0001`);

  const save = async () => {
    setSaving(true);
    try {
      show(await setBranchCode(branch.id, typed));
      toast.success(typed ? `Branch code ${typed} saved` : 'Branch code removed');
    } catch (error) {
      toast.error(error.message || 'Could not save the branch code');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="branch-code-setting" className="border-t border-slate-200 dark:border-slate-700 pt-4">
      {/* A label only when there is a box to type in */}
      {editable ? (
        <label htmlFor={inputId} className={HEADING}>
          {heading}
        </label>
      ) : (
        <p className={HEADING}>{heading}</p>
      )}
      {branch.code_fixed ? (
        <div className="flex items-start gap-2 text-sm text-slate-600 dark:text-slate-300">
          <Lock className="w-4 h-4 mt-0.5 shrink-0" />
          <p>
            <span className="font-semibold">{saved}</span>: this branch&apos;s document numbers already carry it
            ({example(saved)}), so it can&apos;t change. Printed numbers never change.
          </p>
        </div>
      ) : editable ? (
        <div className="space-y-3">
          <div>
            <input
              id={inputId}
              type="text"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              maxLength={BRANCH_CODE_MAX_LENGTH + 2}
              autoComplete="off"
              aria-invalid={Boolean(problem)}
              className={`w-40 px-4 py-2.5 border rounded-lg uppercase bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:border-transparent ${
                problem ? 'border-red-500 focus:ring-red-500' : 'border-slate-300 dark:border-slate-600 focus:ring-blue-500'
              }`}
            />
            <p className={`mt-1.5 text-sm ${problem ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}>
              {problem ||
                (typed
                  ? `New receipts and documents of this branch will be numbered like ${example(typed)} instead of ${example(null)}.`
                  : `Optional. Without one, numbers stay like ${example(null)}.`)}
            </p>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            2 to 5 letters or digits, starting with a letter, different for each branch. Useful when you run
            several branches. You can change it until the first number carries it; then it stays.
          </p>
          <div className="flex justify-end">
            <Button
              type="button"
              variant="secondary"
              icon={Save}
              onClick={save}
              disabled={saving || Boolean(problem) || typed === saved}
            >
              {saving ? 'Saving...' : typed || !saved ? 'Save Branch Code' : 'Remove Branch Code'}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-sm text-slate-600 dark:text-slate-300">
          {saved ? `${saved} (numbers like ${example(saved)})` : `None (numbers like ${example(null)})`}
        </p>
      )}
    </div>
  );
}
