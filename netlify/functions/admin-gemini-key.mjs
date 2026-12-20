
import crypto from "node:crypto";

const json = (status, data) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });

const env = (name) => process.env[name] || "";

function encryptionKey() {
  const key = Buffer.from(env("GEMINI_ENCRYPTION_KEY"), "base64");

  if (key.length !== 32) {
    throw new Error("GEMINI_ENCRYPTION_KEY tidak valid.");
  }

  return key;
}

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    "aes-256-gcm",
    encryptionKey(),
    iv
  );

  const ciphertext = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final()
  ]);

  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    auth_tag: cipher.getAuthTag().toString("base64")
  };
}

async function verifyAdmin(request) {
  const token = request.headers
    .get("authorization")
    ?.replace(/^Bearer\s+/i, "");

  if (!token) {
    throw new Error("Sesi admin tidak ditemukan.");
  }

  const url = env("SUPABASE_URL");
  const anon = env("SUPABASE_ANON_KEY");
  const service = env("SUPABASE_SERVICE_ROLE_KEY");

  if (!url || !anon || !service) {
    throw new Error("Konfigurasi Supabase server belum lengkap.");
  }

  const userResponse = await fetch(`${url}/auth/v1/user`, {
    headers: {
      apikey: anon,
      Authorization: `Bearer ${token}`
    }
  });

  if (!userResponse.ok) {
    throw new Error("Sesi login tidak valid atau kedaluwarsa.");
  }

  const user = await userResponse.json();

  const profileResponse = await fetch(
    `${url}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=role,is_active`,
    {
      headers: {
        apikey: service,
        Authorization: `Bearer ${service}`
      }
    }
  );

 if (!profileResponse.ok) {
  const detail = await profileResponse.text();

  console.error("Profile verification failed:", {
    status: profileResponse.status,
    detail: detail.slice(0, 500)
  });

  throw new Error(
    "Pemeriksaan administrator gagal. HTTP " +
    profileResponse.status + ": " +
    detail.slice(0, 250)
  );
}

  const profiles = await profileResponse.json();
  const profile = profiles[0];

  if (
    !profile ||
    profile.role !== "admin" ||
    profile.is_active !== true
  ) {
    throw new Error("Akses hanya untuk administrator aktif.");
  }

  return { url, service };
}

export default async (request) => {
  try {
    const method = request.method;

    if (!["POST", "DELETE"].includes(method)) {
      return json(405, { error: "Method tidak diizinkan." });
    }

    const { url, service } = await verifyAdmin(request);

    const headers = {
      apikey: service,
      Authorization: `Bearer ${service}`,
      "Content-Type": "application/json"
    };

    const tableUrl =
      `${url}/rest/v1/app_secrets?on_conflict=secret_name`;

    if (method === "POST") {
      const body = await request.json();
      const apiKey = String(body.apiKey || "").trim();

      if (apiKey.length < 20 || apiKey.length > 500) {
        return json(400, {
          error: "Gemini API Key tidak valid."
        });
      }

      const sealed = encrypt(apiKey);

      const response = await fetch(tableUrl, {
        method: "POST",
        headers: {
          ...headers,
          Prefer: "resolution=merge-duplicates,return=minimal"
        },
        body: JSON.stringify({
          secret_name: "gemini_api_key",
          ciphertext: sealed.ciphertext,
          iv: sealed.iv,
          auth_tag: sealed.auth_tag,
          updated_at: new Date().toISOString()
        })
      });

      if (!response.ok) {
        const detail = await response.text();
        console.error("Supabase save error:", detail);

        return json(500, {
          error: "Gagal menyimpan API Key ke Supabase."
        });
      }

      return json(200, {
        ok: true,
        message: "API Key berhasil disimpan secara terenkripsi."
      });
    }

    if (method === "DELETE") {
      const response = await fetch(
        `${url}/rest/v1/app_secrets?secret_name=eq.gemini_api_key`,
        { method: "DELETE", headers }
      );

      if (!response.ok) {
        return json(500, {
          error: "Gagal menghapus API Key."
        });
      }

      return json(200, {
        ok: true,
        message: "API Key berhasil dihapus."
      });
    }

    return json(405, { error: "Method tidak diizinkan." });

  } catch (error) {
    console.error("Admin Gemini function error:", error);

    return json(500, {
      error: error.message || "Terjadi kesalahan server."
    });
  }
};
