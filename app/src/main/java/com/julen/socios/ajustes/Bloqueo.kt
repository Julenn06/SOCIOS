package com.julen.socios.ajustes

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.SystemClock
import android.view.WindowManager
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.core.content.edit
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * El bloqueo de la app con la huella, la cara o el PIN del móvil: si está puesto y cuándo hay que volver a pedirlo.
 *
 * Se pide al abrir la app (un proceso nuevo siempre empieza bloqueado) y al volver a ella tras pasar más de
 * [ESPERA_MS] fuera. Con menos, no: así elegir un archivo para exportar o confirmar el PIN no la vuelve a bloquear.
 */
class Bloqueo(
    private val leerActivo: () -> Boolean,
    private val guardarActivo: (Boolean) -> Unit,
    private val reloj: () -> Long = SystemClock::elapsedRealtime
) {
    private var desbloqueada = false
    private var fueraDesde: Long? = null

    /**
     * Cambia cada vez que la app se bloquea (al abrirse en un proceso nuevo o al volver tras [ESPERA_MS] fuera). La
     * pantalla de bloqueo pide la huella sola una vez por turno: no al girar la pantalla, pero sí tras un bloqueo nuevo
     * aunque se recupere su estado guardado (por ejemplo, si Android cerró la app con ella a la vista).
     */
    var turno: Long = System.nanoTime()
        private set

    /** [bloqueada], para quien tenga que esperar a que se desbloquee (lo que no debe abrirse encima del bloqueo). */
    val estado: StateFlow<Boolean>
        field = MutableStateFlow(leerActivo())

    var activo: Boolean
        get() = leerActivo()
        set(valor) {
            guardarActivo(valor)
            // Quien lo activa ya ha confirmado que es él: no se le pide otra vez enseguida.
            desbloquear()
        }

    /** Si ahora mismo hay que tapar la app y pedir la huella o el PIN. */
    val bloqueada: Boolean get() = activo && !desbloqueada

    fun desbloquear() {
        desbloqueada = true
        // En Android 9 o anterior el PIN se pide en otra pantalla, que deja la app en segundo plano: lo que se tarde
        // en escribirlo no cuenta como tiempo fuera.
        fueraDesde = null
        estado.value = bloqueada
    }

    /** La app deja de verse (no al girar la pantalla ni al cambiar de tema, que solo la recrean). */
    fun alSalir() {
        fueraDesde = reloj()
    }

    /** La app vuelve a verse: si ha estado fuera demasiado, se bloquea. */
    fun alVolver() {
        val desde = fueraDesde ?: return
        fueraDesde = null
        if (reloj() - desde >= ESPERA_MS) {
            desbloqueada = false
            turno = System.nanoTime()
        }
        estado.value = bloqueada
    }

    companion object {
        const val ESPERA_MS = 60_000L

        /**
         * Una huella o cara de clase 3 (fuerte: las que Android acepta para pagar) o, si no, el PIN, patrón o
         * contraseña del móvil. Las de clase 2 (como algunas caras por la cámara, que una foto puede engañar) ya no
         * valen. Excepción: en Android 9 y 10, BiometricPrompt no admite «fuerte o PIN» juntos, así que ahí se queda
         * «cualquiera o PIN» (androidx.biometric, AuthenticatorUtils.isSupportedCombination).
         */
        val AUTENTICADORES =
            if (Build.VERSION.SDK_INT in Build.VERSION_CODES.P..Build.VERSION_CODES.Q) BIOMETRIC_WEAK or DEVICE_CREDENTIAL
            else BIOMETRIC_STRONG or DEVICE_CREDENTIAL

        private const val CLAVE = "bloqueo"

        fun conPreferencias(context: Context): Bloqueo {
            val preferencias = context.getSharedPreferences("ajustes", Context.MODE_PRIVATE)
            return Bloqueo(
                leerActivo = { preferencias.getBoolean(CLAVE, false) },
                guardarActivo = { valor -> preferencias.edit { putBoolean(CLAVE, valor) } }
            )
        }

        /** Si el móvil puede pedir la huella o el PIN; si no, [BiometricManager.canAuthenticate] dice por qué. */
        fun disponibilidad(context: Context): Int = BiometricManager.from(context).canAuthenticate(AUTENTICADORES)
    }
}

/**
 * Con el bloqueo puesto, la miniatura de la app en "Recientes" sale en blanco: si no, enseñaría las cuentas sin
 * pedir nada. Desde Android 13 se quita solo la miniatura; antes, la única forma es FLAG_SECURE, que además impide
 * las capturas de pantalla (solo mientras el bloqueo está puesto: quien lo pone quiere que no se vea).
 */
fun Activity.ocultarEnRecientesSiHaceFalta(bloqueo: Bloqueo) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        setRecentsScreenshotEnabled(!bloqueo.activo)
    } else if (bloqueo.activo) {
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
}
