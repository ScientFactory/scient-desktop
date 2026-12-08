package expo.modules.scientsmscodes

import com.google.android.gms.auth.api.phone.SmsRetriever
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Reads one sign-in text the person allows, for the sign-in their computer is waiting on. */
class ScientSmsCodesModule : Module() {
  private var session: SmsConsentSession? = null

  override fun definition() = ModuleDefinition {
    Name("ScientSmsCodes")

    // Resolves `{ outcome, text? }`: read, declined, timeout, stopped or unavailable.
    AsyncFunction("read") { promise: Promise ->
      session?.finish("stopped")
      val context = appContext.reactContext
        ?: return@AsyncFunction promise.resolve(mapOf("outcome" to "unavailable"))
      val next = SmsConsentSession(
        context,
        startConsent = { onFailure ->
          SmsRetriever.getClient(context).startSmsUserConsent(null)
            .addOnFailureListener { onFailure() }
        },
        launch = { prompt ->
          val activity = appContext.currentActivity
          activity != null && runCatching {
            activity.startActivityForResult(prompt, CONSENT_REQUEST)
          }.isSuccess
        },
        done = { outcome, text ->
          val result = mapOf("outcome" to outcome)
          promise.resolve(if (text == null) result else result + ("text" to text))
        }
      )
      session = next
      next.start()
    }

    Function("stop") {
      session?.finish("stopped")
      session = null
    }

    OnActivityResult { _, payload ->
      val consent = payload.requestCode == CONSENT_REQUEST
      if (consent) session?.consented(payload.resultCode, payload.data)
    }

    OnActivityEntersForeground { session?.showPrompt() }

    OnDestroy { session?.finish("stopped") }
  }

  private companion object {
    const val CONSENT_REQUEST = 0x5C0D
  }
}
