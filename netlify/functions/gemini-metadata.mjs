import { createDecipheriv, randomUUID } from "node:crypto";

// ========================================
// KONFIGURASI MODEL GEMINI
// ========================================

const model = "gemini-3.5-flash-lite";

const endpoint =
  "https://generativelanguage.googleapis.com/v1beta/models/" +
  model +
  ":generateContent";

const env = name =>
  (process.env[name] || "").trim();

const json = (status, body) =>
  Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store"
    }
  });

// ========================================
// PENANGANAN ERROR
// ========================================

class Failure extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ========================================
// DEKRIPSI API KEY GEMINI
// ========================================

function decrypt(row) {
  const key = Buffer.from(
    env("GEMINI_ENCRYPTION_KEY"),
    "base64"
  );

  if (key.length !== 32) {
    throw new Failure(
      500,
      "KEY_CONFIG",
      "Konfigurasi kunci enkripsi server tidak valid."
    );
  }

  try {
    const cipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(row.iv, "base64")
    );

    cipher.setAuthTag(
      Buffer.from(row.auth_tag, "base64")
    );

    return Buffer.concat([
      cipher.update(
        Buffer.from(row.ciphertext, "base64")
      ),
      cipher.final()
    ]).toString("utf8").trim();

  } catch {
    throw new Failure(
      500,
      "KEY_DECRYPT",
      "Server tidak dapat membuka kunci Gemini yang tersimpan."
    );
  }
}

// ========================================
// MENGAMBIL API KEY DARI SUPABASE
// ========================================

async function getKey() {
  const base = env("SUPABASE_URL")
    .replace(/\/+$/, "");

  const service = env(
    "SUPABASE_SERVICE_ROLE_KEY"
  );

  if (!base || !service) {
    throw new Failure(
      500,
      "DB_CONFIG",
      "Konfigurasi Supabase di server belum lengkap."
    );
  }

  const headers = {
    apikey: service
  };

  // Mendukung Supabase Secret Key baru
  // dan Service Role Key lama

  if (!service.startsWith("sb_secret_")) {
    headers.Authorization = "Bearer " + service;
  }

  const path =
    "/rest/v1/app_secrets" +
    "?secret_name=eq.gemini_api_key" +
    "&select=ciphertext,iv,auth_tag" +
    "&limit=1";

  let res;

  try {
    res = await fetch(base + path, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(6000)
    });

  } catch {
    throw new Failure(
      502,
      "DB_CONNECT",
      "Server tidak dapat menghubungi Supabase."
    );
  }

  if (!res.ok) {
    throw new Failure(
      500,
      "DB_READ_" + res.status,
      "Kunci Gemini gagal dibaca dari Supabase."
    );
  }

  const rows = await res.json().catch(() => null);

  if (!Array.isArray(rows)) {
    throw new Failure(
      502,
      "DB_RESPONSE",
      "Respons Supabase tidak valid."
    );
  }

  return rows[0] ? decrypt(rows[0]) : null;
}

// ========================================
// DAFTAR PESAN ERROR GEMINI
// ========================================

const explain = {
  400: "Gemini menolak permintaan. Periksa format foto dan konfigurasi API.",

  401: "Autentikasi Gemini gagal.",

  403: "Gemini menolak akses proyek.",

  404: "Model Gemini tidak tersedia untuk proyek ini.",

  429: "Batas permintaan Gemini tercapai. Periksa kuota proyek.",

  500: "Gemini mengalami kesalahan internal. Coba lagi beberapa saat kemudian.",

  503: "Gemini sedang sibuk. Coba lagi nanti."
};

// ========================================
// PROSES GENERATE METADATA
// ========================================

async function generate(
  key,
  parts,
  test,
  ref,
  started
) {

  const body = JSON.stringify({
    contents: [
      {
        role: "user",
        parts
      }
    ],

    generationConfig: {
      responseMimeType: "application/json",
      maxOutputTokens: test ? 128 : 2048
    }
  });

  // Batas waktu total 45 detik
  const deadline = started + 45000;

  // Maksimal dua percobaan
  for (let attempt = 1; attempt <= 2; attempt++) {

    let res;

    try {

      res = await fetch(endpoint, {
        method: "POST",
        redirect: "error",

        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key
        },

        signal: AbortSignal.timeout(
          Math.max(1, deadline - Date.now())
        ),

        body
      });

    } catch (err) {

      if (err?.name === "TimeoutError") {
        throw new Failure(
          504,
          "GEMINI_TIMEOUT",
          "Waktu permintaan Gemini habis."
        );
      }

      throw new Failure(
        502,
        "GEMINI_CONNECT",
        "Server tidak dapat terhubung ke Gemini."
      );
    }

    // ========================================
    // AUTO RETRY JIKA GEMINI HTTP 500
    // ========================================

    if (!res.ok) {

      const status = res.status;

      await res.body?.cancel().catch(() => {});

      if (
        !test &&
        status === 500 &&
        attempt === 1 &&
        deadline - Date.now() > 10000
      ) {

        console.warn(
          "StockCek",
          ref,
          "GEMINI_500_RETRY"
        );

        // Tunggu satu detik sebelum mencoba ulang
        await new Promise(resolve =>
          setTimeout(resolve, 1000)
        );

        continue;
      }

      throw new Failure(
        status,
        "GEMINI_" + status,
        explain[status] ||
        "Permintaan ke Gemini gagal."
      );
    }

    // ========================================
    // MEMBACA RESPONS GEMINI
    // ========================================

    const data = await res.json()
      .catch(() => null);

    const candidate = data?.candidates?.[0];

    const raw = candidate?.content?.parts
      ?.filter(p => !p.thought)
      .map(p => p.text || "")
      .join("")
      .trim();

    let result;

    try {

      result = JSON.parse(raw);

    } catch {

      throw new Failure(
        502,
        "GEMINI_JSON",
        "Gemini tidak menghasilkan JSON lengkap. Coba lagi."
      );
    }

    // ========================================
    // TES KONEKSI API DARI ADMIN
    // ========================================

    if (test) {

      if (result?.ok !== true) {
        throw new Failure(
          502,
          "GEMINI_TEST",
          "Respons tes Gemini tidak sesuai."
        );
      }

      return {
        ok: true,
        model,
        message:
          "Tes berhasil. Model " +
          model +
          " merespons."
      };
    }

    // ========================================
    // MENGEMBALIKAN HASIL METADATA
    // ========================================

    candidate.content.parts = [
      {
        text: raw
      }
    ];

    return data;
  }
}

// ========================================
// NETLIFY FUNCTION HANDLER
// ========================================

export default async function handler(request) {

  const started = Date.now();

  const ref = randomUUID().slice(0, 8);

  let test = false;

  try {

    // Validasi metode permintaan

    if (
      !["GET", "POST"].includes(request.method)
    ) {
      throw new Failure(
        405,
        "METHOD",
        "Metode tidak didukung."
      );
    }

    let parts;

    if (request.method === "POST") {

      const body = await request.json()
        .catch(() => null);

      if (
        !body ||
        typeof body !== "object"
      ) {
        throw new Failure(
          400,
          "INPUT_JSON",
          "JSON tidak valid."
        );
      }

      test = body.test === true;

      // ========================================
      // MODE TES KONEKSI
      // ========================================

      if (test) {

        parts = [
          {
            text:
              'Return exactly this JSON object: {"ok":true}'
          }
        ];

      } else {

        // ========================================
        // MODE GENERATE METADATA FOTO
        // ========================================

        const {
          imageBase64,
          prompt,
          mimeType = "image/jpeg"
        } = body;

        // Validasi data foto dan prompt

        if (
          typeof imageBase64 !== "string" ||
          !imageBase64 ||
          typeof prompt !== "string" ||
          !prompt.trim()
        ) {

          throw new Failure(
            400,
            "INPUT_MISSING",
            "Foto dan instruksi wajib diisi."
          );
        }

        // Validasi ukuran data

        if (
          imageBase64.length > 15000000 ||
          prompt.length > 12000
        ) {

          throw new Failure(
            413,
            "INPUT_SIZE",
            "Foto atau instruksi terlalu besar."
          );
        }

        // Validasi format foto

        if (
          ![
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/heic",
            "image/heif"
          ].includes(mimeType)
        ) {

          throw new Failure(
            400,
            "INPUT_MIME",
            "Format foto tidak didukung."
          );
        }

        // Menyiapkan data untuk Gemini

        parts = [
          {
            text: prompt
          },
          {
            inlineData: {
              mimeType,
              data: imageBase64
            }
          }
        ];
      }
    }

    // ========================================
    // MEMERIKSA API KEY
    // ========================================

    const key = await getKey();

    // Status konfigurasi API di halaman admin

    if (request.method === "GET") {

      return json(200, {
        configured: Boolean(key),
        model
      });
    }

    if (!key) {

      throw new Failure(
        400,
        "KEY_EMPTY",
        "Simpan API Key melalui halaman Admin terlebih dahulu."
      );
    }

    // ========================================
    // MENJALANKAN GEMINI
    // ========================================

    return json(
      200,
      await generate(
        key,
        parts,
        test,
        ref,
        started
      )
    );

  } catch (e) {

    // ========================================
    // PENANGANAN ERROR TERPERINCI
    // ========================================

    const err =
      e instanceof Failure
        ? e
        : new Failure(
            500,
            "FUNCTION_ERROR",
            "Terjadi kesalahan pada fungsi metadata."
          );

    const message =
      err.message +
      " [" +
      err.code +
      " / " +
      ref +
      "]";

    // Log aman tanpa menampilkan API Key

    console.error(
      "StockCek",
      ref,
      err.code,
      err.status
    );

    // Menyesuaikan format error Admin dan Index

    return json(err.status, {

      error:
        test || request.method === "GET"
          ? message
          : {
              message,
              code: err.code
            },

      ref

    });
  }
}
