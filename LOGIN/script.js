const neonClient = window.neonClient;
if (!neonClient) throw new Error("Neon client is not available. Load neonClient.bundle.js first.");

document.getElementById("loginForm").addEventListener("submit", async function(event) {
  event.preventDefault();

  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value.trim();
  const errorMessage = document.getElementById("error-message");

  if (!email || !password) {
    errorMessage.textContent = "Both fields are required!";
    return;
  }

  const { data, error } = await neonClient.auth.signInWithPassword({
    email: email,
    password: password,
  });

  if (error) {
    errorMessage.textContent = "Login failed: " + error.message;
    return;
  }

  alert("Login successful!");
  window.location.href = "dashboard.html";
});