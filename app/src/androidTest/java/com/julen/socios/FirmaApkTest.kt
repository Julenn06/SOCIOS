package com.julen.socios

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.julen.socios.actualizaciones.DescargaDanadaException
import com.julen.socios.actualizaciones.FirmaApk
import java.io.File
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith

/** Que Android deja leer la firma de un APK suelto en este dispositivo: si no, no se podría actualizar nunca. */
@RunWith(AndroidJUnit4::class)
class FirmaApkTest {

    private val instrumentacion = InstrumentationRegistry.getInstrumentation()

    @Test
    fun elApkDeLaPropiaAppPasa() {
        val app = instrumentacion.targetContext
        FirmaApk.comprobar(app, File(app.applicationInfo.sourceDir))
    }

    @Test
    fun unApkDeOtraAppNoPasa() {
        val app = instrumentacion.targetContext
        // El APK de los tests: otro paquete.
        assertThrows(DescargaDanadaException::class.java) {
            FirmaApk.comprobar(app, File(instrumentacion.context.applicationInfo.sourceDir))
        }
    }

    @Test
    fun unArchivoQueNoEsUnApkNoPasa() {
        val app = instrumentacion.targetContext
        val basura = File(app.cacheDir, "no-es-un-apk.apk").apply { writeText("hola") }
        try {
            assertThrows(DescargaDanadaException::class.java) { FirmaApk.comprobar(app, basura) }
        } finally {
            basura.delete()
        }
    }
}
