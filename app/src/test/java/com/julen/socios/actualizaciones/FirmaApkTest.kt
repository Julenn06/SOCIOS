package com.julen.socios.actualizaciones

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FirmaApkTest {

    @Test
    fun `vale si comparten un certificado, también tras rotar la clave`() {
        assertTrue(FirmaApk.coinciden(setOf("a"), setOf("a")))
        assertTrue(FirmaApk.coinciden(setOf("vieja", "nueva"), setOf("vieja")))
    }

    @Test
    fun `no vale con otra clave ni sin firma legible`() {
        assertFalse(FirmaApk.coinciden(setOf("otra"), setOf("a")))
        assertFalse(FirmaApk.coinciden(emptySet(), setOf("a")))
        assertFalse(FirmaApk.coinciden(setOf("a"), emptySet()))
    }
}
