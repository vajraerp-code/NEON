import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import {
  getCachedAuthState,
  getRememberMe,
  getSavedAutoLoginCreds,
  getSavedFullName,
  hydrateSavedCredsFromIDB,
  saveNeonAccessToken,
  sb,
  setCachedAuthState,
  setRememberMe,
  setSavedAutoLoginCreds,
  setSavedFullName,
} from './supabase';
import { UserProfile } from './types';

interface CachedAuthPayload {
  profile: UserProfile;
  permissions: Record<string, boolean>;
}

interface AuthContextValue {
  profile: UserProfile | null;
  permissions: Record<string, boolean>;
  loading: boolean;
  isAdminOrOwner: boolean;
  canApproveCash: boolean;
  hasAccess: (pageKey: string) => boolean;
  login: (fullName: string, password: string, remember: boolean) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function normalizeNeonPassword(raw: string): string {
  const p = String(raw || '');
  return p.length >= 8 ? p : `${p}#Vajra88`;
}

function isHardAuthInvalidError(err: { message?: string; status?: number } | null | undefined): boolean {
  if (!err) return false;
  const msg = String(err.message || '').toLowerCase();
  if (err.status === 401 || err.status === 403) return true;
  return (
    msg.includes('invalid_grant') ||
    msg.includes('refresh_token_not_found') ||
    msg.includes('invalid refresh token') ||
    msg.includes('user not found') ||
    msg.includes('user from sub claim in jwt does not exist')
  );
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const cachedInit = getRememberMe() ? getCachedAuthState<CachedAuthPayload>() : null;
  const [profile, setProfile] = useState<UserProfile | null>(cachedInit?.profile || null);
  const [permissions, setPermissions] = useState<Record<string, boolean>>(cachedInit?.permissions || {});
  const [loading, setLoading] = useState(true);

  const verifyingRef = useRef(false);
  const explicitLogoutRef = useRef(false);
  const autoReloginInFlightRef = useRef<Promise<{
    ok: boolean;
    session?: { user?: { id?: string }; access_token?: string; expires_at?: number } | null;
  }> | null>(null);
  const refreshInFlightRef = useRef<Promise<boolean> | null>(null);

  /**
   * Silent Auto-Relogin Recovery:
   * If Supabase refresh token ever expired, rotated on another device, or Android WebView cleared storage,
   * seamlessly re-sign in using the saved Remember Me credentials (backed by localStorage + Native Android
   * SharedPreferences) so the user NEVER randomly gets kicked back to the Login screen!
   */
  const attemptSilentAutoRelogin = useCallback(async (): Promise<{
    ok: boolean;
    session?: { user?: { id?: string }; access_token?: string; expires_at?: number } | null;
  }> => {
    if (explicitLogoutRef.current || !getRememberMe()) return { ok: false };
    const creds = getSavedAutoLoginCreds() || (await hydrateSavedCredsFromIDB());
    if (!creds?.email || !creds?.password) return { ok: false };

    if (autoReloginInFlightRef.current) {
      return autoReloginInFlightRef.current;
    }

    const promise = (async () => {
      try {
        for (let attempt = 1; attempt <= 2; attempt++) {
          const { data, error } = await sb.auth.signInWithPassword({
            email: creds.email.trim().toLowerCase(),
            password: normalizeNeonPassword(creds.password),
          });
          if (!error && (data?.session?.user?.id || data?.user?.id)) {
            const sess = data?.session || null;
            if (sess?.access_token) {
              saveNeonAccessToken(sess.access_token);
            }
            return { ok: true, session: sess };
          }
          // NEVER erase saved credentials on transient/auth glitches — keep Remember Me credentials intact!
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 900));
          }
        }
        return { ok: false };
      } catch {
        // Offline / network drop — keep saved creds intact for next retry!
        return { ok: false };
      } finally {
        autoReloginInFlightRef.current = null;
      }
    })();

    autoReloginInFlightRef.current = promise;
    return promise;
  }, []);

  const safeRefreshSession = useCallback(async (): Promise<boolean> => {
    if (refreshInFlightRef.current) return refreshInFlightRef.current;
    const p = (async () => {
      try {
        const { data, error } = await sb.auth.refreshSession();
        if (data?.session) {
          if (data.session.access_token) saveNeonAccessToken(data.session.access_token);
          return true;
        }
        // On iOS Safari / cross-site Neon Auth, refreshSession may return { session: null, error: null }
        // when third-party cookies expire — always recover seamlessly via silent auto-relogin!
        if (!error || isHardAuthInvalidError(error) || getRememberMe()) {
          const rec = await attemptSilentAutoRelogin();
          return rec.ok;
        }
        return false;
      } catch {
        const rec = await attemptSilentAutoRelogin();
        return rec.ok;
      } finally {
        refreshInFlightRef.current = null;
      }
    })();
    refreshInFlightRef.current = p;
    return p;
  }, [attemptSilentAutoRelogin]);

  const loadUserAndPermissions = useCallback(async (): Promise<UserProfile | null> => {
    if (verifyingRef.current) return null;
    verifyingRef.current = true;
    try {
      const { data: sessionRes, error: sessErr } = await sb.auth.getSession();
      let session: { user?: { id?: string }; access_token?: string; expires_at?: number } | null =
        sessionRes?.session || null;

      // If no active session exists (expired / wiped by iOS Safari or OS) and Remember Me is ON -> silently auto-relogin!
      if (!session && !explicitLogoutRef.current && getRememberMe()) {
        const recovered = await attemptSilentAutoRelogin();
        if (recovered.ok) {
          if (recovered.session) {
            session = recovered.session;
          } else {
            const { data: retrySess } = await sb.auth.getSession();
            session = retrySess?.session || null;
          }
        }
      }

      if (!session) {
        if (!sessErr) {
          // If Remember Me is ON and we have cached profile + saved creds, keep user signed in while offline/waking up!
          const fallback = !explicitLogoutRef.current && getRememberMe() ? getCachedAuthState<CachedAuthPayload>() : null;
          const hasCreds = Boolean(getSavedAutoLoginCreds() || (await hydrateSavedCredsFromIDB()));
          if (fallback?.profile && hasCreds) {
            setProfile(fallback.profile);
            setPermissions(fallback.permissions || {});
            return fallback.profile;
          }
          // Keep saved creds intact so LoginScreen pre-fills Name & Password for 1-tap login!
          setProfile(null);
          setPermissions({});
        }
        return null;
      }

      // If access token is expired or expiring within 2 minutes, safely refresh or auto-relogin
      const expiresAtMs = (session.expires_at || 0) * 1000;
      if (expiresAtMs > 0 && expiresAtMs < Date.now() + 120_000) {
        const refreshed = await safeRefreshSession();
        if (refreshed) {
          const { data: latest } = await sb.auth.getSession();
          if (latest?.session) session = latest.session;
        }
      }

      const userId = session.user?.id;
      if (!userId) return null;
      if (session.access_token) {
        saveNeonAccessToken(session.access_token);
      }

      // First try Neon's get_or_link_my_profile RPC so Neon Auth user UUID links cleanly to user_profiles
      let prof: { id: string; email?: string; full_name?: string; role?: string; approved?: boolean } | null = null;
      let profErr: { message?: string; status?: number } | null = null;
      try {
        const savedName = getSavedFullName() || getSavedAutoLoginCreds()?.fullName || null;
        const { data: rpcData, error: rpcErr } = await sb.rpc('get_or_link_my_profile', {
          p_full_name: savedName,
        });
        if (!rpcErr && rpcData) {
          const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
          if (row && row.id) prof = row;
        }
      } catch {
        // fallback below
      }

      if (!prof) {
        const res = await sb
          .from('user_profiles')
          .select('id, email, full_name, role, approved')
          .or(`auth_user_id.eq.${userId},id.eq.${userId}`)
          .limit(1)
          .maybeSingle();
        prof = res.data;
        profErr = res.error as unknown as { message?: string; status?: number } | null;
      }

      if (profErr) {
        if (isHardAuthInvalidError(profErr as unknown as { message?: string; status?: number })) {
          const recovered = await attemptSilentAutoRelogin();
          if (recovered.ok) {
            verifyingRef.current = false;
            return await loadUserAndPermissions();
          }
          await sb.auth.signOut().catch(() => {});
          setCachedAuthState(null);
          setProfile(null);
          setPermissions({});
          return null;
        }
        const fallback = getRememberMe() ? getCachedAuthState<CachedAuthPayload>() : null;
        if (fallback?.profile && fallback.profile.id === userId) {
          setProfile(fallback.profile);
          setPermissions(fallback.permissions || {});
          return fallback.profile;
        }
        return null;
      }

      if (!prof) {
        // Transient profile fetch miss — keep cached profile if available and DO NOT erase saved password!
        const fallback = getRememberMe() ? getCachedAuthState<CachedAuthPayload>() : null;
        if (fallback?.profile) {
          setProfile(fallback.profile);
          setPermissions(fallback.permissions || {});
          return fallback.profile;
        }
        setProfile(null);
        setPermissions({});
        return null;
      }

      if (!prof.approved) {
        await sb.auth.signOut().catch(() => {});
        setCachedAuthState(null);
        setProfile(null);
        setPermissions({});
        return null;
      }

      const userProfile: UserProfile = {
        id: prof.id,
        email: prof.email || '',
        full_name: prof.full_name || prof.email || 'USER',
        role: (prof.role || 'PENDING').toUpperCase(),
        approved: !!prof.approved,
      };

      const { data: accessRows } = await sb
        .from('user_page_access')
        .select('page_key, allowed')
        .eq('user_id', userProfile.id);

      const permMap: Record<string, boolean> = {};
      (accessRows || []).forEach((r: { page_key: string; allowed: boolean }) => {
        permMap[r.page_key] = r.allowed === true;
      });

      setProfile(userProfile);
      setPermissions(permMap);
      if (getRememberMe()) {
        setCachedAuthState({ profile: userProfile, permissions: permMap });
      }
      return userProfile;
    } catch {
      const fallback = getRememberMe() ? getCachedAuthState<CachedAuthPayload>() : null;
      if (fallback?.profile) {
        setProfile(fallback.profile);
        setPermissions(fallback.permissions || {});
        return fallback.profile;
      }
      return null;
    } finally {
      verifyingRef.current = false;
    }
  }, [attemptSilentAutoRelogin, safeRefreshSession]);

  useEffect(() => {
    let active = true;
    (async () => {
      await loadUserAndPermissions();
      if (active) setLoading(false);
    })();

    const { data: sub } = sb.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        if (explicitLogoutRef.current || !getRememberMe() || !getSavedAutoLoginCreds()) {
          setCachedAuthState(null);
          setProfile(null);
          setPermissions({});
        } else {
          // Unexpected token expiry / rotation SIGNED_OUT while Remember Me is ON -> silently recover!
          attemptSilentAutoRelogin().then((rec) => {
            if (rec.ok) {
              loadUserAndPermissions();
            } else if (typeof navigator === 'undefined' || navigator.onLine !== false) {
              setCachedAuthState(null);
              setProfile(null);
              setPermissions({});
            }
          });
        }
      } else if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') {
        loadUserAndPermissions();
      }
    });

    const keepSessionFresh = async () => {
      try {
        if (explicitLogoutRef.current) return;
        const { data } = await sb.auth.getSession();
        const sess = data?.session;
        if (!sess) {
          if (getRememberMe() && getSavedAutoLoginCreds()) {
            const rec = await attemptSilentAutoRelogin();
            if (rec.ok) await loadUserAndPermissions();
          }
          return;
        }
        const expMs = (sess.expires_at || 0) * 1000;
        if (expMs > 0 && expMs < Date.now() + 300_000) {
          await safeRefreshSession();
        }
      } catch {
        // ignore offline errors
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        keepSessionFresh();
      }
    };
    const onOnline = () => {
      keepSessionFresh().then(() => loadUserAndPermissions());
    };
    const onPageShow = () => {
      keepSessionFresh();
    };

    const onFocus = () => {
      keepSessionFresh();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onFocus);

    // On-demand session renewal ONLY (no idle background timer) so Neon enters Sleep Mode cleanly when idle!
    return () => {
      active = false;
      sub.subscription.unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onFocus);
    };
  }, [attemptSilentAutoRelogin, loadUserAndPermissions, safeRefreshSession]);

  const login = useCallback(
    async (fullNameInput: string, password: string, remember: boolean) => {
      const fullName = fullNameInput.trim().toUpperCase();
      if (!fullName || !password) {
        return { ok: false, error: 'Please enter full name and password.' };
      }

      explicitLogoutRef.current = false;
      setRememberMe(remember);
      if (remember) {
        setSavedFullName(fullName);
      } else {
        setSavedFullName('');
        setSavedAutoLoginCreds(null);
        setCachedAuthState(null);
      }

      try {
        // Look up email by Full Name securely via Neon's lookup_login_email RPC
        const { data: rpcLookup, error: lookupErr } = await sb.rpc('lookup_login_email', {
          p_full_name: fullName,
        });

        if (lookupErr) {
          return { ok: false, error: `Could not verify name: ${lookupErr.message}` };
        }
        const lookupRow = Array.isArray(rpcLookup) ? rpcLookup[0] : rpcLookup;
        const lookedUpEmail =
          typeof lookupRow === 'string'
            ? lookupRow
            : (lookupRow?.email || lookupRow?.lookup_login_email || '');

        if (!lookedUpEmail) {
          return { ok: false, error: 'Full name not found. Check exact spelling.' };
        }

        const cleanEmail = String(lookedUpEmail).trim().toLowerCase();
        const { data: signInData, error: signInErr } = await sb.auth.signInWithPassword({
          email: cleanEmail,
          password: normalizeNeonPassword(password),
        });

        if (signInErr) {
          const msg = signInErr.message.toLowerCase();
          if (msg.includes('invalid login credentials') || msg.includes('invalid email or password') || msg.includes('invalid password')) {
            return { ok: false, error: 'Wrong password or invalid full name.' };
          }
          return { ok: false, error: signInErr.message };
        }

        if (!signInData?.user) {
          return { ok: false, error: 'Sign in failed. Try again.' };
        }
        if (signInData.session?.access_token) {
          saveNeonAccessToken(signInData.session.access_token);
        }

        let freshProfile: { id: string; email?: string; full_name?: string; role?: string; approved?: boolean } | null = null;
        let freshErr: unknown = null;
        for (let attempt = 0; attempt < 3 && !freshProfile; attempt++) {
          if (attempt > 0) {
            await new Promise((r) => setTimeout(r, attempt === 1 ? 450 : 900));
          }
          try {
            const { data: linkedData, error: linkedErr } = await sb.rpc('get_or_link_my_profile', {
              p_full_name: fullName,
            });
            if (!linkedErr && linkedData) {
              const row = Array.isArray(linkedData) ? linkedData[0] : linkedData;
              if (row && row.id) {
                freshProfile = row;
                break;
              }
            }
          } catch {
            // fallback below
          }
          const res = await sb
            .from('user_profiles')
            .select('id, email, full_name, role, approved')
            .or(`auth_user_id.eq.${signInData.user.id},id.eq.${signInData.user.id}`)
            .limit(1)
            .maybeSingle();
          if (res.data) {
            freshProfile = res.data;
            freshErr = null;
            break;
          }
          freshErr = res.error;
        }

        if (freshErr || !freshProfile) {
          explicitLogoutRef.current = true;
          await sb.auth.signOut().catch(() => {});
          return { ok: false, error: 'User profile not found.' };
        }

        if (!freshProfile.approved) {
          explicitLogoutRef.current = true;
          await sb.auth.signOut().catch(() => {});
          return { ok: false, error: 'Your account is waiting for Owner/Admin approval.' };
        }

        // Persist Remember Me credentials in localStorage + Native Android SharedPreferences!
        if (remember) {
          setSavedFullName(fullName);
          setSavedAutoLoginCreds({ fullName, email: cleanEmail, password });
        } else {
          setSavedAutoLoginCreds(null);
        }

        await loadUserAndPermissions();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Unexpected login error.' };
      }
    },
    [loadUserAndPermissions]
  );

  const logout = useCallback(async () => {
    explicitLogoutRef.current = true;
    saveNeonAccessToken(null);
    // Keep saved Remember Me credentials intact if Remember Me is ON so password stays pre-filled!
    if (!getRememberMe()) {
      setSavedAutoLoginCreds(null);
    }
    setCachedAuthState(null);
    await sb.auth.signOut().catch(() => {});
    setProfile(null);
    setPermissions({});
  }, []);

  const role = (profile?.role || '').toUpperCase();
  const isAdminOrOwner = role === 'OWNER' || role === 'ADMIN';
  const canApproveCash = isAdminOrOwner || role === 'MANAGER';

  const hasAccess = useCallback(
    (pageKey: string) => {
      if (!profile) return false;
      if (isAdminOrOwner) return true;
      return permissions[pageKey] === true;
    },
    [profile, isAdminOrOwner, permissions]
  );

  return (
    <AuthContext.Provider
      value={{
        profile,
        permissions,
        loading,
        isAdminOrOwner,
        canApproveCash,
        hasAccess,
        login,
        logout,
        refreshProfile: async () => {
          await loadUserAndPermissions();
        },
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
