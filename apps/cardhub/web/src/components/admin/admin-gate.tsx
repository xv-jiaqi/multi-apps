import { observer } from 'mobx-react-lite';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { t } from '@repo/shared';
import '../../lib/admin-i18n';
import { useStores } from '../../stores/root-store';

const AdminAccessContext = createContext<(() => void) | null>(null);

export function useReportForbidden(): () => void {
  const report = useContext(AdminAccessContext);
  return report ?? (() => undefined);
}

export const AdminGate = observer(function AdminGate({ children }: { children: ReactNode }) {
  const { locale, session } = useStores();
  const location = useLocation();
  const tt = (key: string) => t(locale.locale, key);
  const [revoked, setRevoked] = useState(false);
  const reportForbidden = useCallback(() => setRevoked(true), []);

  if (!session.isAuthenticated) {
    return (
      <p className="rounded-lg border border-dashed border-neutral-300 p-8 text-center text-neutral-600">
        <Link to="/login" state={{ from: location.pathname }} className="text-link hover:underline">
          {tt('admin.loginRequired')}
        </Link>
      </p>
    );
  }

  // Item 29 / #362: a banned admin has no admin rights, same as a non-admin.
  const activeAdmin = session.isAdmin && !session.isBanned;

  if (!activeAdmin || revoked) {
    return (
      <p className="rounded-lg border border-dashed border-neutral-300 p-8 text-center text-neutral-600">
        {tt('admin.adminOnly')}
      </p>
    );
  }

  return (
    <AdminAccessContext.Provider value={reportForbidden}>{children}</AdminAccessContext.Provider>
  );
});
