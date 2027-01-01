package com.remoteandroidtv.companion

import android.util.Base64
import java.security.MessageDigest
import java.security.SecureRandom

/** Lowercase hex SHA-256 of arbitrary bytes. */
fun sha256Hex(bytes: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
    val out = StringBuilder(digest.size * 2)
    for (b in digest) out.append(String.format("%02x", b.toInt() and 0xFF))
    return out.toString()
}

/** Lowercase hex SHA-256 of a UTF-8 string. */
fun sha256Hex(text: String): String = sha256Hex(text.toByteArray(Charsets.UTF_8))

/** 32 random bytes, base64url without padding — same format as the bridge's tokens. */
fun randomToken(random: SecureRandom): String {
    val bytes = ByteArray(32)
    random.nextBytes(bytes)
    return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
}

/** Constant-time comparison of two strings (used for pairing codes and token hashes). */
fun safeEqual(a: String, b: String): Boolean =
    MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))

/** "a1b2c3…" → "A1:B2:C3:…" for display only. */
fun formatFingerprint(fingerprint: String): String =
    fingerprint.uppercase().chunked(2).joinToString(":")
