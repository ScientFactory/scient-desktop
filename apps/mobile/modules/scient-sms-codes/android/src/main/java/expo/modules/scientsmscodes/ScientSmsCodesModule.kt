package expo.modules.scientsmscodes

import android.app.Activity
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import com.google.android.gms.auth.api.phone.SmsRetriever
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference

/** Reads one sign-in text the person allows, for the sign-in their computer is waiting on. */
class ScientSmsCodesModule : Module() {
  private var session: SmsConsentSession? = null
  private var foreground = false
  private var listens = 0

  override fun definition() = ModuleDefinition {
    Name("ScientSmsCodes")

    OnCreate { foreground = resumed(appContext.currentActivity) }

    // Resolves `{ outcome, text? }`: read, declined, timeout, stopped or unavailable.
    AsyncFunction("read") { promise: Promise ->
      session?.finish("stopped")
      val context = appContext.reactContext
        ?: return@AsyncFunction promise.resolve(mapOf("outcome" to "unavailable"))
      var shownFrom: WeakReference<Activity>? = null
      val next = SmsConsentSession(
        context,
        // Lower 16 bits only: FragmentActivity refuses larger request codes.
        requestCode = CONSENT_REQUEST + (listens++ and 0xFF),
        startConsent = { onFailure ->
          SmsRetriever.getClient(context).startSmsUserConsent(null)
            .addOnFailureListener { onFailure() }
        },
        launch = { prompt, requestCode ->
          val activity = appContext.currentActivity
          activity?.startActivityForResult(prompt, requestCode)
          shownFrom = activity?.let(::WeakReference)
          activity != null
        },
        close = { requestCode -> shownFrom?.get()?.finishActivity(requestCode) },
        done = { outcome, text ->
          val result = mapOf("outcome" to outcome)
          promise.resolve(if (text == null) result else result + ("text" to text))
        },
        foreground = foreground
      )
      session = next
      next.start()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("stop") {
      session?.finish("stopped")
      session = null
    }.runOnQueue(Queues.MAIN)

    OnActivityResult { _, payload ->
      session?.activityResult(payload.requestCode, payload.resultCode, payload.data)
    }

    OnActivityEntersForeground {
      foreground = true
      session?.enteredForeground()
    }

    OnActivityEntersBackground {
      foreground = false
      session?.enteredBackground()
    }

    OnDestroy { session?.finish("stopped") }
  }

  private companion object {
    const val CONSENT_REQUEST = 0x5C00

    fun resumed(activity: Activity?): Boolean {
      val state = (activity as? LifecycleOwner)?.lifecycle?.currentState ?: return false
      return state.isAtLeast(Lifecycle.State.RESUMED)
    }
  }
}
