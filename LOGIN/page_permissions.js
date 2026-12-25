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
      if (localStorage.getItem("vajra_web_remember_me") === "false") return;
      const { data } = await permClient.auth.getSession();
      const sess = data?.session;
      const expMs = (sess?.expires_at || 0) * 1000;
      if (sess && expMs > Date.now() + 240000) return;
      const ref = await permClient.auth.refreshSession().catch(() => null);
      if (ref?.data?.session) return;
      const raw = localStorage.getItem("vajra_web_saved_creds_v1");
      if (!raw) return;
      const creds = JSON.parse(atob(raw));
      if (!creds?.email || !creds?.password) return;
      const pwd = String(creds.password).length >= 8 ? creds.password : (creds.password + "#Vajra88");
      await permClient.auth.signInWithPassword({
        email: String(creds.email).trim().toLowerCase(),
        password: pwd
      });
    } catch (_) {}
  };
  // On-demand session check ONLY when user returns to the tab (no idle background timer, so Neon sleeps cleanly!)
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") keepWebSessionFresh();
  });
}

async function getLoggedInProfile() {
  if (!permClient) {
    alert("Neon client not initialized.");
    window.location.href = "index.html";
    return null;
  }

  let { data, error } = await permClient.auth.getUser();

  if (error || !data?.user) {
    // Try silent session refresh or Remember-Me auto-relogin before bouncing to Login
    try {
      const ref = await permClient.auth.refreshSession();
      if (ref?.data?.session?.user) {
        data = { user: ref.data.session.user };
        error = null;
      }
    } catch (_) {}

    if (error || !data?.user) {
      try {
        if (localStorage.getItem("vajra_web_remember_me") !== "false") {
          const raw = localStorage.getItem("vajra_web_saved_creds_v1");
          if (raw) {
            const creds = JSON.parse(atob(raw));
            if (creds?.email && creds?.password) {
              const pwd = String(creds.password).length >= 8 ? creds.password : (creds.password + "#Vajra88");
              const res = await permClient.auth.signInWithPassword({
                email: String(creds.email).trim().toLowerCase(),
                password: pwd
              });
              if (!res?.error && res?.data?.user) {
                data = { user: res.data.user };
                error = null;
              }
            }
          }
        }
      } catch (_) {}
    }
  }

  if (error || !data?.user) {
    ["user_id", "email", "username", "full_name", "role", "approved"].forEach(k => localStorage.removeItem(k));
    window.location.href = "index.html";
    return null;
  }

  let profile = null;

  try {
    const { data: rpcData, error: rpcError } = await permClient.rpc("get_or_link_my_profile", {
      p_full_name: localStorage.getItem("full_name") || null
    });
    if (!rpcError) {
      const row = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (row && row.id) profile = row;
    }
  } catch (_) {}

  if (!profile) {
    try {
      const { data: sessionData } = await permClient.auth.getSession();
      const token = sessionData?.session?.access_token;
      const response = await fetch(permissionApiUrl("/api/profile"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({})
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok && result.profile) {
        profile = result.profile;
      }
    } catch (_) {}
  }

  if (!profile) {
    alert("User profile not found.");
    await permClient.auth.signOut();
    localStorage.clear();
    window.location.href = "index.html";
    return null;
  }

  if (!profile.approved) {
    alert("Your account is waiting for approval.");
    await permClient.auth.signOut();
    localStorage.clear();
    window.location.href = "index.html";
    return null;
  }

  localStorage.setItem("user_id", profile.id || "");
  localStorage.setItem("email", profile.email || "");
  localStorage.setItem("username", profile.full_name || profile.email || "User");
  localStorage.setItem("full_name", profile.full_name || "");
  localStorage.setItem("role", profile.role || "PENDING");
  localStorage.setItem("approved", profile.approved ? "true" : "false");

  return profile;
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
  const allowed = await hasPageAccess(pageKey);
  if (!allowed) {
    alert("You do not have permission to open this page.");
    window.location.href = "dashboard.html";
    return false;
  }
  return true;
}

async function requireActionAccess(actionKey, message = "You do not have permission for this action.") {
  const allowed = await hasActionAccess(actionKey);
  if (!allowed) {
    alert(message);
    return false;
  }
  return true;
}

async function logoutPermissionUser() {
  if (permClient) {
    await permClient.auth.signOut();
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
