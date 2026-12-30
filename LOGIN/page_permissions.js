// page_permissions.js

const permClient = window.neonClient;

function permissionApiUrl(path) {
  return location.hostname.endsWith("github.io")
    ? `https://nserp-vajra-voice-api.onrender.com${path}`
    : path;
}

if (!permClient) {
  console.error("Neon client is not initialized. Make sure neonClient.bundle.js is loaded before page_permissions.js");
}

// Auto keep-alive for Neon Auth on Web ERP pages (renews session every 6 min & on tab focus so user stays signed in)
if (typeof window !== "undefined" && permClient && !window.__vajraNeonKeepAliveInstalled) {
  window.__vajraNeonKeepAliveInstalled = true;
  const keepWebSessionFresh = async () => {
    try {
      const { data } = await permClient.auth.getSession();
      const sess = data?.session;
      const expMs = (sess?.expires_at || 0) * 1000;
      if (sess && expMs > Date.now() + 240000) return;
      await permClient.auth.refreshSession().catch(() => null);
    } catch (_) {}
  };
  // On-demand session check ONLY when user returns to the tab (no idle background timer, so Neon sleeps cleanly!)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") keepWebSessionFresh();
  });
}

let __vajraProfileCache = null;
let __vajraProfileCacheAt = 0;
let __vajraProfileInFlight = null;

function readLocalCachedProfile() {
  const id = (localStorage.getItem("user_id") || "").trim();
  const fullName = (localStorage.getItem("full_name") || localStorage.getItem("username") || "").trim();
  const email = (localStorage.getItem("email") || "").trim();
  const role = (localStorage.getItem("role") || "").trim();
  const approved = localStorage.getItem("approved") === "true";
  if (id && approved && role && (fullName || email)) {
    return { id, email, full_name: fullName, role, approved: true };
  }
  return null;
}

async function fetchProfileDirect(uid, email) {
  if (!uid && !email) return { profile: null, hadError: false };
  try {
    let query = permClient
      .from("user_profiles")
      .select("id, email, full_name, role, approved");
    if (uid) {
      query = query.or(`auth_user_id.eq.${uid},id.eq.${uid}`);
    } else {
      query = query.ilike("email", email);
    }
    const { data, error } = await query.limit(1).maybeSingle();
    if (error) return { profile: null, hadError: true };
    if (data && data.id) return { profile: data, hadError: false };
    return { profile: null, hadError: false };
  } catch (_) {
    return { profile: null, hadError: true };
  }
}

async function getLoggedInProfile(forceRefresh = false) {
  if (!permClient) {
    alert("Neon client not initialized.");
    window.location.href = "index.html";
    return null;
  }

  // Reuse verified profile for 2 minutes on the same page to prevent redundant Neon calls
  if (!forceRefresh && __vajraProfileCache && (Date.now() - __vajraProfileCacheAt) < 120000) {
    return __vajraProfileCache;
  }

  if (!forceRefresh && __vajraProfileInFlight) {
    return __vajraProfileInFlight;
  }

  __vajraProfileInFlight = (async () => {
    // 1. Ensure Neon Auth session is fresh BEFORE calling RPC (prevents silent anonymous fallback!)
    let session = null;
    try {
      const { data: sData } = await permClient.auth.getSession();
      session = sData?.session || null;
      const expMs = (session?.expires_at || 0) * 1000;
      if (!session || (expMs > 0 && expMs < Date.now() + 180000)) {
        const ref = await permClient.auth.refreshSession().catch(() => null);
        if (ref?.data?.session) session = ref.data.session;
      }
    } catch (_) {}

    let user = session?.user || null;
    if (!user) {
      try {
        const { data: uData } = await permClient.auth.getUser();
        user = uData?.user || null;
      } catch (_) {}
    }

    if (!user) {
      try {
        const ref = await permClient.auth.refreshSession();
        if (ref?.data?.session?.user) {
          session = ref.data.session;
          user = ref.data.session.user;
        }
      } catch (_) {}
    }

    if (!user) {
      ["user_id", "email", "username", "full_name", "role", "approved"].forEach(k => localStorage.removeItem(k));
      window.location.href = "index.html";
      return null;
    }

    let profile = null;
    let hadTransientError = false;
    const savedName = localStorage.getItem("full_name") || null;

    // 2. Try get_or_link_my_profile with automatic token refresh & retry on cold start
    for (let attempt = 0; attempt < 3 && !profile; attempt++) {
      if (attempt > 0) {
        try {
          const ref = await permClient.auth.refreshSession();
          if (ref?.data?.session) {
            session = ref.data.session;
            if (ref.data.session.user) user = ref.data.session.user;
          }
        } catch (_) {}
        await new Promise(r => setTimeout(r, attempt === 1 ? 450 : 900));
      }

      try {
        const { data: rpcData, error: rpcError } = await permClient.rpc("get_or_link_my_profile", {
          p_full_name: savedName
        });
        if (!rpcError) {
          const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
          if (row && row.id) {
            profile = row;
            break;
          }
        } else {
          hadTransientError = true;
        }
      } catch (_) {
        hadTransientError = true;
      }

      // Direct table fallback (matches both auth_user_id and id)
      const direct = await fetchProfileDirect(user.id, user.email);
      if (direct.profile) {
        profile = direct.profile;
        break;
      }
      if (direct.hadError) hadTransientError = true;
    }

    // 3. Optional backend API fallback
    if (!profile) {
      try {
        const { data: sessionData } = await permClient.auth.getSession();
        const token = sessionData?.session?.access_token;
        if (token) {
          const response = await fetch(permissionApiUrl("/api/profile"), {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({})
          });
          const result = await response.json().catch(() => ({}));
          if (response.ok && result.profile) {
            profile = result.profile;
          } else if (!response.ok) {
            hadTransientError = true;
          }
        }
      } catch (_) {
        hadTransientError = true;
      }
    }

    // 4. If user is already logged in & approved on this device and Neon had a transient hiccup/cold start,
    //    keep working seamlessly with the verified local profile instead of falsely kicking them out!
    if (!profile) {
      const localProfile = readLocalCachedProfile();
      if (localProfile && user?.id) {
        console.warn("Using verified local profile during transient Neon auth/network blip.");
        __vajraProfileCache = localProfile;
        __vajraProfileCacheAt = Date.now() - 90000; // re-verify again in 30s
        return localProfile;
      }

      // Check if session actually expired rather than profile genuinely missing
      const { data: recheck } = await permClient.auth.getSession().catch(() => ({ data: null }));
      if (!recheck?.session) {
        ["user_id", "email", "username", "full_name", "role", "approved"].forEach(k => localStorage.removeItem(k));
        window.location.href = "index.html";
        return null;
      }

      if (hadTransientError) {
        alert("Temporary connection issue while verifying your account. Please refresh the page.");
        return null;
      }

      alert("User profile not found.");
      await permClient.auth.signOut().catch(() => {});
      ["user_id", "email", "username", "full_name", "role", "approved"].forEach(k => localStorage.removeItem(k));
      window.location.href = "index.html";
      return null;
    }

    if (!profile.approved) {
      alert("Your account is waiting for approval.");
      await permClient.auth.signOut().catch(() => {});
      ["user_id", "email", "username", "full_name", "role", "approved"].forEach(k => localStorage.removeItem(k));
      window.location.href = "index.html";
      return null;
    }

    localStorage.setItem("user_id", profile.id || "");
    localStorage.setItem("email", profile.email || "");
    localStorage.setItem("username", profile.full_name || profile.email || "User");
    localStorage.setItem("full_name", profile.full_name || "");
    localStorage.setItem("role", profile.role || "PENDING");
    localStorage.setItem("approved", profile.approved ? "true" : "false");

    __vajraProfileCache = profile;
    __vajraProfileCacheAt = Date.now();
    return profile;
  })();

  try {
    return await __vajraProfileInFlight;
  } finally {
    __vajraProfileInFlight = null;
  }
}

async function hasPageAccess(pageKey) {
  const profile = await getLoggedInProfile();
  if (!profile) return false;

  const role = (profile.role || "").toUpperCase();

  if (role === "OWNER" || role === "ADMIN") return true;

  const { data, error } = await permClient
    .from("user_page_access")
    .select("allowed")
    .eq("user_id", profile.id)
    .eq("page_key", pageKey)
    .maybeSingle();

  if (error) {
    console.error("Permission fetch error:", error);
    return false;
  }

  return !!(data && data.allowed === true);
}

async function hasActionAccess(actionKey) {
  const profile = await getLoggedInProfile();
  if (!profile) return false;

  const role = (profile.role || "").toUpperCase();

  if (role === "OWNER" || role === "ADMIN") return true;

  const { data, error } = await permClient
    .from("user_page_access")
    .select("allowed")
    .eq("user_id", profile.id)
    .eq("page_key", actionKey)
    .maybeSingle();

  if (error) {
    console.error("Action permission fetch error:", error);
    return false;
  }

  return !!(data && data.allowed === true);
}

async function requirePageAccess(pageKey) {
  const profile = await getLoggedInProfile();
  if (!profile) return false;

  const role = (profile.role || "").toUpperCase();
  if (role === "OWNER" || role === "ADMIN") return true;

  const allowed = await hasPageAccess(pageKey);
  if (!allowed) {
    alert("You do not have permission to open this page.");
    window.location.href = "dashboard.html";
    return false;
  }
  return true;
}

async function requireActionAccess(actionKey, message = "You do not have permission for this action.") {
  const profile = await getLoggedInProfile();
  if (!profile) return false;
  const allowed = await hasActionAccess(actionKey);
  if (!allowed) {
    alert(message);
    return false;
  }
  return true;
}

async function logoutPermissionUser() {
  __vajraProfileCache = null;
  __vajraProfileCacheAt = 0;
  if (permClient) {
    await permClient.auth.signOut().catch(() => {});
  }
  localStorage.clear();
  window.location.href = "index.html";
}

function setPermissionUserBadge(roleElementId = "userRoleBadge", welcomeElementId = "welcome") {
  const username = localStorage.getItem("username") || "User";
  const role = (localStorage.getItem("role") || "PENDING")
    .toLowerCase()
    .replace(/\b\w/g, c => c.toUpperCase());

  const roleEl = document.getElementById(roleElementId);
  const welcomeEl = document.getElementById(welcomeElementId);

  if (roleEl) roleEl.innerText = role;
  if (welcomeEl) welcomeEl.innerText = `Welcome, ${username}`;
}

async function getBillEditAccess(saleId) {
  if (await hasActionAccess("sales_edit")) return { allowed:true, permanent:true, grantId:null };
  const { data, error } = await permClient.rpc("get_bill_edit_grant", { p_sale_id:saleId });
  if (error) { console.error("Bill edit grant check failed:", error); return { allowed:false }; }
  const row = Array.isArray(data) ? data[0] : data;
  return { allowed:!!row?.allowed, permanent:false, grantId:row?.grant_id || null };
}
