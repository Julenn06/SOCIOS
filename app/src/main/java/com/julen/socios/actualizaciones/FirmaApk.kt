package com.julen.socios.actualizaciones

import android.content.Context
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.security.MessageDigest

/**
 * Comprueba que el APK descargado es de esta app y está firmado con la misma clave que la instalada.
 *
 * El SHA-256 y el tamaño que se comprueban al descargar vienen de la misma respuesta de GitHub que el archivo: si
 * alguien pudiera cambiar la publicación, cambiaría las dos cosas. La firma, no: la clave no está en GitHub. Android
 * rechazaría igualmente instalar una actualización con otra firma, pero así ni siquiera se ofrece.
 */
object FirmaApk {

    /** @throws DescargaDanadaException si no es de esta app, no tiene firma legible o la firma no coincide. */
    fun comprobar(context: Context, apk: File) {
        val pm = context.packageManager
        val descargado = pm.getPackageArchiveInfo(apk.path, BANDERAS)
            ?: throw DescargaDanadaException("El archivo descargado no es un APK válido")
        if (descargado.packageName != context.packageName) {
            throw DescargaDanadaException("El APK descargado es de otra app (${descargado.packageName})")
        }
        val instalado = pm.getPackageInfo(context.packageName, BANDERAS)
        if (!coinciden(huellas(descargado), huellas(instalado))) {
            throw DescargaDanadaException("El APK descargado no está firmado con la clave de la app instalada")
        }
    }

    /**
     * Si comparten algún certificado. Sin certificados en uno de los dos, no: si no se puede leer la firma, no se
     * instala. Con la historia de rotación de Android 9+, una clave nueva que la app haya rotado sigue valiendo.
     */
    internal fun coinciden(descargado: Set<String>, instalado: Set<String>): Boolean =
        descargado.isNotEmpty() && instalado.isNotEmpty() && descargado.any { it in instalado }

    /** SHA-256 (hex) de cada certificado de firma. */
    private fun huellas(info: PackageInfo): Set<String> {
        val certificados = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val firma = info.signingInfo ?: return emptySet()
            if (firma.hasMultipleSigners()) firma.apkContentsSigners else firma.signingCertificateHistory
        } else {
            @Suppress("DEPRECATION")
            info.signatures
        } ?: return emptySet()
        return certificados.map { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).toHexString() }.toSet()
    }

    @Suppress("DEPRECATION")
    private val BANDERAS =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES
        else PackageManager.GET_SIGNATURES
}
