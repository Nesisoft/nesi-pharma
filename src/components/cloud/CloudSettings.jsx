import React, { useCallback, useEffect, useState } from 'react';
import { Cloud, CloudOff, Lock, RefreshCw, Check, Send, Download } from 'lucide-react';
import toast from 'react-hot-toast';
import { Card, Button, Badge, Alert, Input, Modal } from '@/components/common';
import { FeatureLockedHint } from '@/components/common/FeatureLockedHint';
import { FEATURES } from '@/config/features';
import {
  getCloudOverview,
  checkCloudConnection,
  checkInvite,
  joinCloud,
  stopJoining,
  syncNow,
  takeCloudCopy,
  checkJoinAgain,
  joinAgain,
  inviteCodeOrNull,
} from '@/services/cloudLink';

const formatDate = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
};

const formatDay = (value) => {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString();
};

function BranchCodesNeeded({ names }) {
  if (!names?.length) return null;
  return (
    <Alert
      type="warning"
      title="Every branch needs a code first"
      message={`Give each branch a code in Settings > Pharmacy Info before joining. Without one: ${names.join(', ')}.`}
    />
  );
}

function Row({ label, children }) {
  return (
    <div className="flex flex-wrap gap-x-3 text-sm">
      <span className="w-40 shrink-0 text-slate-500 dark:text-slate-400">{label}</span>
      <span className="text-slate-800 dark:text-slate-100">{children}</span>
    </div>
  );
}

// Photos and scans going across (backend services/cloudFiles.js)
function filesText(files) {
  if (!files) return 'Up to date';
  if (files.sending) return "Sending this PC's photos to the cloud";
  if (files.waitingHere > 0) {
    return `${files.waitingHere} not here yet: they come once the PC they were added on syncs`;
  }
  return 'Up to date';
}

// Sending this PC's changes (backend services/cloudSync.js)
function SyncStatus({ overview, sendingNow, onSendNow }) {
  const sync = overview.sync || {};
  const refused = sync.refusedTotal || 0;
  const notSaved = sync.fetchRefusedTotal || 0;
  return (
    <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
      <div className="space-y-2">
        <Row label="Last sent">{sync.lastPushAt ? formatDate(sync.lastPushAt) : 'Not yet'}</Row>
        <Row label="Changes waiting">{overview.waitingChanges ?? 0}</Row>
        <Row label="Last received">{sync.lastFetchAt ? formatDate(sync.lastFetchAt) : 'Not yet'}</Row>
        <Row label="Photos and scans">{filesText(overview.files)}</Row>
      </div>
      {sync.stopped ? (
        <Alert type="error" title="This PC has stopped sending its changes to the cloud" message={sync.stopped.message} />
      ) : (
        sync.lastError && (
          <Alert
            type="warning"
            title="The last changes didn't reach the cloud"
            message={`${sync.lastError.message} This PC tries again by itself.`}
          />
        )
      )}
      {!sync.stopped && overview.files?.error && (
        <Alert
          type="warning"
          title="Some photos and scans didn't go across"
          message={`${overview.files.error.message} This PC tries again by itself.`}
        />
      )}
      {!sync.stopped && sync.fetchError && (
        <Alert
          type="warning"
          title="The cloud's latest changes didn't reach this PC"
          message={`${sync.fetchError.message} This PC tries again by itself.`}
        />
      )}
      {refused > 0 && (
        <Alert
          type="warning"
          title={`The cloud refused ${refused} of this PC's changes`}
          message="They are still on this PC, and the cloud keeps them for Adurofie support. The other changes went in. Contact Adurofie support if this number grows."
        />
      )}
      {notSaved > 0 && (
        <Alert
          type="warning"
          title={`This PC couldn't save ${notSaved} of the cloud's changes`}
          message="The cloud keeps them, and this PC kept a copy for Adurofie support. The other changes went in. Contact Adurofie support if this number grows."
        />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" icon={RefreshCw} onClick={onSendNow} disabled={sendingNow || Boolean(sync.stopped)}>
          {sendingNow ? 'Syncing...' : 'Sync Now'}
        </Button>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          Changes made on this PC are sent to the cloud, and changes made elsewhere are received, every few seconds while it is
          connected.
        </span>
      </div>
    </div>
  );
}

const changes = (count) => `${count} ${count === 1 ? 'change' : 'changes'}`;

// The stops a PC starts again from (backend services/cloudCopy.js)
const TAKES_COPY = ['DATA_RESTORED', 'COPY_NEEDED'];

// What taking the cloud's copy does, said before it is done
function WhatTheCopyDoes({ waiting, branch }) {
  return (
    <div className="space-y-2 text-sm text-slate-600 dark:text-slate-300">
      {branch && (
        <p>
          This PC becomes the PC of <strong>{branch.name}</strong>: from now on its sales, stock and cash are that branch&apos;s.
        </p>
      )}
      <p>
        This PC&apos;s data is replaced by the cloud&apos;s: the pharmacy&apos;s products, customers, suppliers, staff and settings, and
        the sales, stock and cash of this PC&apos;s {branch ? 'branch' : 'branches'}.
      </p>
      <p>
        Changes made here that never reached the cloud
        {waiting > 0 ? ` (${changes(waiting)} waiting)` : ''} are not sent. A safety copy of this PC&apos;s data is made first:
        Backup &amp; Restore lists it as &quot;Before a restore&quot;.
      </p>
      <p>This PC keeps its licence, its shop network PCs, its backups and its own settings. Selling here waits while the data is replaced.</p>
    </div>
  );
}

/**
 * A PC that stopped syncing starts again: one restored from a backup (or that
 * joined again) takes the cloud's copy; one the cloud no longer knows joins
 * again with a new PC code from the cloud's Settings > Branches first.
 */
function StartAgain({ overview, onDone, onFailed }) {
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [codeText, setCodeText] = useState('');
  // What the checked PC code joins: { code, pharmacy, branch }
  const [checked, setChecked] = useState(null);
  const stopped = overview.sync?.stopped?.code;
  const rejoin = stopped === 'DEVICE_NOT_LINKED';
  if (!rejoin && !TAKES_COPY.includes(stopped)) return null;
  const code = inviteCodeOrNull(codeText);

  const check = async () => {
    if (!code) {
      toast.error("The PC's code has 16 letters and digits, like ABCD-EFGH-JKMN-PQRS");
      return;
    }
    setWorking(true);
    try {
      const answer = await checkJoinAgain(code);
      setChecked({ ...answer, code });
    } catch (error) {
      toast.error(error.message || 'Could not check the code');
    } finally {
      setWorking(false);
    }
  };

  const go = async () => {
    setConfirming(false);
    setWorking(true);
    try {
      const data = rejoin ? await joinAgain(checked.code) : await takeCloudCopy();
      toast.success("This PC has the cloud's data now and syncs again");
      setChecked(null);
      setCodeText('');
      onDone(data.overview);
    } catch (error) {
      toast.error(error.message || "Could not take the cloud's copy");
      onFailed();
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
      {rejoin ? (
        <>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            To start again, an administrator makes a code for this PC on the cloud&apos;s Settings &gt; Branches, for the branch it
            sells for. This PC then joins again as that branch&apos;s PC and takes the cloud&apos;s data.
          </p>
          {!checked ? (
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-72">
                <Input
                  label="PC code"
                  placeholder="ABCD-EFGH-JKMN-PQRS"
                  value={codeText}
                  disabled={working}
                  onChange={(event) => setCodeText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') check();
                  }}
                />
              </div>
              <Button icon={Check} onClick={check} disabled={working || !codeText.trim()}>
                Check Code
              </Button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-4 space-y-2">
                <Row label="PC code">
                  <span className="font-mono">{checked.code}</span>
                </Row>
                <Row label="Joins as the PC of">
                  {checked.branch?.name}
                  {checked.branch?.code ? ` (${checked.branch.code})` : ''}
                </Row>
                <Row label="Valid until">{formatDate(checked.expiresAt)}</Row>
              </div>
              <div className="flex flex-wrap gap-3">
                <Button icon={Send} onClick={() => setConfirming(true)} disabled={working}>
                  {working ? 'Joining...' : 'Join Again'}
                </Button>
                <Button variant="secondary" onClick={() => setChecked(null)} disabled={working}>
                  Use Another Code
                </Button>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button icon={Download} onClick={() => setConfirming(true)} disabled={working}>
            {working ? "Taking the Cloud's Copy..." : "Take the Cloud's Copy"}
          </Button>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            This PC&apos;s data is replaced by the cloud&apos;s, and it syncs again.
          </span>
        </div>
      )}
      {working && (
        <Alert
          type="info"
          title="Fetching the pharmacy's data from the cloud"
          message="Keep Adurofie open until this finishes. It can take a few minutes on a slow connection."
        />
      )}
      <Modal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        title={rejoin ? 'Join the cloud again?' : "Take the cloud's copy?"}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={go}>
              {rejoin ? 'Join Again' : "Take the Cloud's Copy"}
            </Button>
          </>
        }
      >
        <WhatTheCopyDoes waiting={overview.waitingChanges || 0} branch={rejoin ? checked?.branch : null} />
      </Modal>
    </div>
  );
}

// What Sync Now did
function syncedMessage(sent = 0, received = 0) {
  if (!sent && !received) return 'This PC and the cloud are up to date';
  if (!received) return `Sent ${changes(sent)} to the cloud`;
  if (!sent) return `Received ${changes(received)} from the cloud`;
  return `Sent ${changes(sent)} to the cloud and received ${changes(received)}`;
}

/**
 * Settings > Cloud on the main PC: join the Adurofie cloud with an invite
 * code from Adurofie (services/cloudLink.js; the cloudSync plan feature).
 * The data is sent once, and from then on every change on this PC is sent
 * to the cloud.
 */
export function CloudSettings() {
  const [overview, setOverview] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [inviteText, setInviteText] = useState('');
  // What the checked invite joins: { invite, pharmacyCode, name, expiresAt }
  const [checked, setChecked] = useState(null);
  const [connection, setConnection] = useState(null);
  const [checkingConnection, setCheckingConnection] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [sendingNow, setSendingNow] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await getCloudOverview();
      setOverview(data);
      setLoadError(null);
      return data;
    } catch (error) {
      setLoadError(error.message || 'Could not read the cloud settings');
      return null;
    }
  }, []);

  const lookAtConnection = useCallback(async () => {
    setCheckingConnection(true);
    try {
      setConnection(await checkCloudConnection());
    } catch (error) {
      setConnection({ ok: false, error: { message: error.message } });
    } finally {
      setCheckingConnection(false);
    }
  }, []);

  useEffect(() => {
    load().then((data) => {
      if (data?.state === 'joined') lookAtConnection();
    });
  }, [load, lookAtConnection]);

  if (!overview) {
    return (
      <Card title="Cloud">
        {loadError ? (
          <Alert type="error" title="Could not load" message={loadError} />
        ) : (
          <p className="text-sm text-slate-500 dark:text-slate-400">Loading...</p>
        )}
      </Card>
    );
  }

  const { state, inPlan, available } = overview;
  const invite = inviteCodeOrNull(inviteText);

  const check = async () => {
    if (!invite) {
      toast.error('An invite code has 16 letters and digits, like ABCD-EFGH-JKMN-PQRS');
      return;
    }
    setBusy(true);
    try {
      const answer = await checkInvite(invite);
      setChecked({ ...answer, invite });
    } catch (error) {
      toast.error(error.message || 'Could not check the invite code');
    } finally {
      setBusy(false);
    }
  };

  // A first join (with the checked invite), or trying one again (without)
  const join = async (code) => {
    setBusy(true);
    setSending(true);
    try {
      const data = await joinCloud(code);
      setOverview(data);
      setChecked(null);
      setInviteText('');
      toast.success(`This pharmacy has joined the cloud as ${data.pharmacy.code}`);
      lookAtConnection();
    } catch (error) {
      toast.error(error.message || 'Could not join the cloud');
      // Joining may have stopped, or be waiting to be tried again
      const data = await load();
      if (data?.state !== 'not_joined') setChecked(null);
    } finally {
      setSending(false);
      setBusy(false);
    }
  };

  const sendNow = async () => {
    setSendingNow(true);
    try {
      const { result, overview: data } = await syncNow();
      setOverview(data);
      const fetched = result.fetch;
      if (result.outcome === 'sent' && fetched?.outcome === 'failed') {
        toast.error(fetched.error?.message || "Could not receive the cloud's changes");
      } else if (result.outcome === 'sent') {
        toast.success(syncedMessage(result.sent, fetched?.applied));
      } else if (result.outcome === 'failed') {
        toast.error(result.error?.message || 'Could not send the changes');
      } else if (result.outcome === 'stopped') {
        toast.error(result.stopped?.message || 'This PC has stopped sending its changes');
      } else if (result.outcome === 'busy') {
        toast.error('A backup is being restored. Try again when it has finished.');
      }
    } catch (error) {
      toast.error(error.message || 'Could not send the changes');
    } finally {
      setSendingNow(false);
    }
  };

  const stop = async () => {
    setConfirmStop(false);
    setBusy(true);
    try {
      setOverview(await stopJoining());
      toast.success('Joining the cloud is stopped');
    } catch (error) {
      toast.error(error.message || 'Could not stop joining');
    } finally {
      setBusy(false);
    }
  };

  const sendingNote = sending && (
    <Alert
      type="info"
      title="Sending the pharmacy's data to the cloud"
      message="Keep Adurofie open until this finishes. It can take a few minutes on a slow connection; the pharmacy can keep selling meanwhile."
    />
  );

  if (state === 'joined') {
    return (
      <Card
        title="Cloud"
        subtitle="This pharmacy is on the Adurofie cloud"
        action={<Badge variant="success">Joined</Badge>}
      >
        <div className="space-y-4">
          <div className="space-y-2">
            <Row label="Pharmacy code">
              <span className="font-mono">{overview.pharmacy?.code}</span>
            </Row>
            <Row label="Name on the cloud">{overview.pharmacy?.name}</Row>
            <Row label="Joined">{formatDate(overview.joinedAt)}</Row>
            {overview.device?.name && <Row label="This PC">{overview.device.name}</Row>}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Staff sign in on the cloud with the pharmacy code <span className="font-mono">{overview.pharmacy?.code}</span>, their
            username and their password.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            {connection === null || checkingConnection ? (
              <span className="text-sm text-slate-500 dark:text-slate-400">Checking the connection...</span>
            ) : connection.ok ? (
              <span className="flex items-center gap-2 text-sm text-green-700 dark:text-green-300">
                <Cloud className="w-4 h-4" /> Connected to the cloud
              </span>
            ) : (
              <span className="flex items-center gap-2 text-sm text-orange-700 dark:text-orange-300">
                <CloudOff className="w-4 h-4" /> {connection.error?.message || "Can't reach the cloud at the moment."}
              </span>
            )}
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={lookAtConnection} disabled={checkingConnection}>
              Check Again
            </Button>
          </div>

          <SyncStatus overview={overview} sendingNow={sendingNow} onSendNow={sendNow} />
          <StartAgain
            overview={overview}
            onDone={(data) => {
              setOverview(data);
              lookAtConnection();
            }}
            onFailed={load}
          />
        </div>
      </Card>
    );
  }

  if (state === 'joining') {
    return (
      <>
        <Card title="Cloud" subtitle="Joining didn't finish" action={<Badge variant="warning">Not finished</Badge>}>
          <div className="space-y-4">
            {sendingNote || (
              <Alert
                type="warning"
                title="This PC can't tell whether the pharmacy joined"
                message={`The last try to join as ${overview.invite?.pharmacyCode} got no answer from the cloud. Try again: the cloud finishes the join or takes the data again. Every change on this PC is recorded meanwhile, so nothing is missed.`}
              />
            )}
            <BranchCodesNeeded names={overview.branchesWithoutCode} />
            <div className="flex flex-wrap gap-3">
              <Button icon={RefreshCw} onClick={() => join(null)} disabled={busy || !available}>
                Try Again
              </Button>
              <Button variant="secondary" onClick={() => setConfirmStop(true)} disabled={busy}>
                Stop Joining
              </Button>
            </div>
            {overview.invite?.startedAt && (
              <p className="text-xs text-slate-500 dark:text-slate-400">Started {formatDate(overview.invite.startedAt)}.</p>
            )}
          </div>
        </Card>
        <Modal
          isOpen={confirmStop}
          onClose={() => setConfirmStop(false)}
          title="Stop joining the cloud?"
          footer={
            <>
              <Button variant="secondary" onClick={() => setConfirmStop(false)}>
                Keep Trying
              </Button>
              <Button variant="danger" onClick={stop}>
                Stop Joining
              </Button>
            </>
          }
        >
          <p className="text-sm text-slate-600 dark:text-slate-300">
            This PC stops recording changes for the cloud and forgets the invite code. If the pharmacy did join, Adurofie support has
            to remove it from the cloud before it can join again.
          </p>
        </Modal>
      </>
    );
  }

  // Not joined
  if (!inPlan) {
    return (
      <Card title="Cloud" subtitle="Branches that keep selling offline and sync with the cloud">
        <div className="flex items-start gap-3">
          <Lock className="w-5 h-5 text-slate-400 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-2">
              The pharmacy&apos;s data goes to the Adurofie cloud: the owner can see every branch online, and each branch keeps selling
              when its internet is down.
            </p>
            <FeatureLockedHint feature={FEATURES.MODULES.CLOUD_SYNC} subject="The cloud" />
          </div>
        </div>
      </Card>
    );
  }

  if (!available) {
    return (
      <Card title="Cloud" subtitle="Branches that keep selling offline and sync with the cloud">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          The Adurofie cloud isn&apos;t open yet. When it is, this is where the pharmacy joins it, with an invite code from Adurofie.
        </p>
      </Card>
    );
  }

  return (
    <Card title="Join the cloud" subtitle="With an invite code from Adurofie">
      <div className="space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          The pharmacy&apos;s data is sent to the Adurofie cloud once, from this PC, and from then on every change made here is recorded
          for the cloud. The pharmacy keeps selling while it is sent.
        </p>
        <BranchCodesNeeded names={overview.branchesWithoutCode} />
        {sendingNote}

        {!checked ? (
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-72">
              <Input
                label="Invite code"
                placeholder="ABCD-EFGH-JKMN-PQRS"
                value={inviteText}
                disabled={busy}
                onChange={(event) => setInviteText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') check();
                }}
              />
            </div>
            <Button icon={Check} onClick={check} disabled={busy || !inviteText.trim()}>
              Check Code
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg border border-slate-200 dark:border-slate-700 p-4 space-y-2">
              <Row label="Invite code">
                <span className="font-mono">{checked.invite}</span>
              </Row>
              <Row label="Joins as">
                <span className="font-mono">{checked.pharmacyCode}</span>
                {checked.name ? ` (${checked.name})` : ''}
              </Row>
              <Row label="Valid until">{formatDay(checked.expiresAt)}</Row>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Staff will sign in on the cloud with the pharmacy code <span className="font-mono">{checked.pharmacyCode}</span>.
            </p>
            <div className="flex flex-wrap gap-3">
              <Button
                icon={Send}
                onClick={() => join(checked.invite)}
                disabled={busy || overview.branchesWithoutCode?.length > 0}
              >
                {sending ? 'Sending...' : checked.joined ? 'Finish Joining' : 'Join the Cloud'}
              </Button>
              <Button variant="secondary" onClick={() => setChecked(null)} disabled={busy}>
                Use Another Code
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

export default CloudSettings;
