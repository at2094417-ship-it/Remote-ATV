package com.remoteandroidtv.companion

import android.content.Context
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.util.Log
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.BasicConstraints
import org.bouncycastle.asn1.x509.ExtendedKeyUsage
import org.bouncycastle.asn1.x509.Extension
import org.bouncycastle.asn1.x509.GeneralName
import org.bouncycastle.asn1.x509.GeneralNames
import org.bouncycastle.asn1.x509.KeyPurposeId
import org.bouncycastle.asn1.x509.KeyUsage
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.jce.provider.BouncyCastleProvider
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import java.io.ByteArrayInputStream
import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.security.spec.PKCS8EncodedKeySpec
import java.util.Date
import java.util.UUID

/**
 * Per-install identity of the TV companion: a stable device id, a display name
 * and a self-signed RSA-2048 TLS certificate generated on first launch.
 *
 * The connector pins the SHA-256 fingerprint of this certificate (advertised in
 * the mDNS TXT record), so it is never sent anywhere except the local network.
 */
class IdentityStore(context: Context) {
    private val prefs = context.getSharedPreferences("companion_identity", Context.MODE_PRIVATE)

    val deviceId: String
    val name: String
    val certificate: X509Certificate
    val privateKey: PrivateKey
    /** Lowercase hex SHA-256 of the DER certificate — matches Node's fingerprint256 after normalisation. */
    val fingerprint: String

    init {
        val existingId = prefs.getString(KEY_ID, null)
        val keyB64 = prefs.getString(KEY_KEY, null)
        val certB64 = prefs.getString(KEY_CERT, null)
        if (existingId != null && keyB64 != null && certB64 != null) {
            deviceId = existingId
            privateKey = decodePrivateKey(keyB64)
            certificate = decodeCertificate(certB64)
            // Re-create the fingerprint from the certificate that is actually used.
            fingerprint = sha256Hex(certificate.encoded)
        } else {
            val id = UUID.randomUUID().toString()
            deviceId = id
            val (key, cert) = generate(id)
            privateKey = key
            certificate = cert
            fingerprint = sha256Hex(cert.encoded)
            prefs.edit()
                .putString(KEY_ID, deviceId)
                .putString(KEY_KEY, Base64.encodeToString(privateKey.encoded, Base64.NO_WRAP))
                .putString(KEY_CERT, Base64.encodeToString(certificate.encoded, Base64.NO_WRAP))
                .apply()
        }
        name = resolveName(context)
    }

    private fun generate(id: String): Pair<PrivateKey, X509Certificate> {
        val bc = BouncyCastleProvider()
        val generator = KeyPairGenerator.getInstance("RSA", bc)
        generator.initialize(2048, SecureRandom())
        val keyPair = generator.generateKeyPair()

        val now = System.currentTimeMillis()
        val subject = X500Name("CN=$id, O=Remote Android TV, OU=TV Companion")
        val builder = JcaX509v3CertificateBuilder(
            subject,
            BigInteger(160, SecureRandom()),
            Date(now - DAY_MS),
            Date(now + 3650L * DAY_MS),
            subject,
            keyPair.public,
        )
        builder.addExtension(Extension.basicConstraints, true, BasicConstraints(false))
        builder.addExtension(
            Extension.keyUsage,
            true,
            KeyUsage(KeyUsage.digitalSignature or KeyUsage.keyEncipherment),
        )
        builder.addExtension(Extension.extendedKeyUsage, false, ExtendedKeyUsage(KeyPurposeId.id_kp_serverAuth))
        builder.addExtension(
            Extension.subjectAlternativeName,
            false,
            GeneralNames(GeneralName(GeneralName.dNSName, "$id.local")),
        )
        val signer = JcaContentSignerBuilder("SHA256withRSA").setProvider(bc).build(keyPair.private)
        val certificate = JcaX509CertificateConverter().setProvider(bc).getCertificate(builder.build(signer))
        return Pair(keyPair.private, certificate)
    }

    private fun decodePrivateKey(b64: String): PrivateKey {
        val der = Base64.decode(b64, Base64.NO_WRAP)
        return KeyFactory.getInstance("RSA").generatePrivate(PKCS8EncodedKeySpec(der))
    }

    private fun decodeCertificate(b64: String): X509Certificate {
        val der = Base64.decode(b64, Base64.NO_WRAP)
        return CertificateFactory.getInstance("X.509")
            .generateCertificate(ByteArrayInputStream(der)) as X509Certificate
    }

    private fun resolveName(context: Context): String {
        val fromSettings = try {
            Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME)
        } catch (t: Throwable) {
            Log.d(TAG, "Device name not readable: ${t.message}")
            null
        }
        val raw = fromSettings?.trim()?.takeIf { it.isNotEmpty() }
            ?: Build.MODEL?.trim().orEmpty()
        return raw.ifEmpty { "Android TV" }.take(60)
    }

    companion object {
        private const val TAG = "IdentityStore"
        private const val KEY_ID = "id"
        private const val KEY_KEY = "key"
        private const val KEY_CERT = "cert"
        private const val DAY_MS = 24L * 60 * 60 * 1000
    }
}
