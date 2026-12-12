package expo.modules.scientsmscodes

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status

/**
 * One wait for one text, through Android's SMS User Consent: Play services shows the person the
 * next text that holds a code and hands it over only on Allow. No SMS permission is used.
 */
internal class SmsConsentSession(
  private val context: Context,
  /** This listen's own, so a prompt left from an earlier listen never answers this one. */
  private val requestCode: Int,
  /** Starts Play services' five-minute listen; calls back when it cannot. */
  private val startConsent: (onFailure: () -> Unit) -> Unit,
  /** Shows Play services' prompt for [requestCode]; false when no activity can show it yet. */
  private val launch: (prompt: Intent, requestCode: Int) -> Boolean,
  /** Closes the prompt shown for [requestCode]. */
  private val close: (requestCode: Int) -> Unit,
  private val done: (outcome: String, text: String?) -> Unit
) {
  /** Android 10+ silently drops an activity started from the background. */
  private var foreground = false
  private var finished = false
  private var registered = false
  private var pendingPrompt: Intent? = null
  private var promptShown = false

  private val receiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action != SmsRetriever.SMS_RETRIEVED_ACTION) return
      val status = intent.extras?.getStatus()
      when (status?.statusCode) {
        CommonStatusCodes.SUCCESS -> {
          val prompt = intent.extras?.getConsentIntent()
          if (prompt == null || !fromPlayServices(prompt)) return finish("unavailable")
          pendingPrompt = prompt
          showPrompt()
        }
        CommonStatusCodes.TIMEOUT -> finish("timeout")
      }
    }
  }

  fun start(foreground: Boolean) {
    this.foreground = foreground
    ContextCompat.registerReceiver(
      context,
      receiver,
      IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION),
      SmsRetriever.SEND_PERMISSION,
      null,
      // Play services is another app; its permission guards the receiver.
      ContextCompat.RECEIVER_EXPORTED
    )
    registered = true
    startConsent { finish("unavailable") }
  }

  /** A text that arrived while the app was in the background is asked about once it is back. */
  fun enteredForeground() {
    foreground = true
    showPrompt()
  }

  fun enteredBackground() {
    foreground = false
  }

  private fun showPrompt() {
    val prompt = pendingPrompt
    if (prompt == null || finished || !foreground) return
    // Play services' prompt no longer starts: the listen ends instead of waiting on nothing.
    val shown = runCatching { launch(prompt, requestCode) }
      .getOrElse { return finish("unavailable") }
    if (shown) {
      pendingPrompt = null
      promptShown = true
    }
  }

  /** An activity result; only this listen's own prompt answers it. */
  fun activityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    if (requestCode != this.requestCode || !promptShown) return
    promptShown = false
    val text = data?.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE)
    val allowed = resultCode == Activity.RESULT_OK && text != null
    if (allowed) finish("read", text) else finish("declined")
  }

  @Synchronized
  fun finish(outcome: String, text: String? = null) {
    if (finished) return
    finished = true
    pendingPrompt = null
    if (promptShown) {
      promptShown = false
      runCatching { close(requestCode) }
    }
    if (registered) {
      registered = false
      runCatching { context.unregisterReceiver(receiver) }
    }
    done(outcome, text)
  }

  // Android's intent-redirection guidance: start only Play services' own prompt, granting nothing.
  private fun fromPlayServices(prompt: Intent): Boolean {
    val target = prompt.resolveActivity(context.packageManager) ?: return false
    val grants = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
    return target.packageName == PLAY_SERVICES && prompt.flags and grants == 0
  }

  companion object {
    const val PLAY_SERVICES = "com.google.android.gms"
  }
}

@Suppress("DEPRECATION")
private fun android.os.Bundle.getStatus(): Status? =
  if (android.os.Build.VERSION.SDK_INT >= 33) {
    getParcelable(SmsRetriever.EXTRA_STATUS, Status::class.java)
  } else {
    get(SmsRetriever.EXTRA_STATUS) as? Status
  }

@Suppress("DEPRECATION")
private fun android.os.Bundle.getConsentIntent(): Intent? =
  if (android.os.Build.VERSION.SDK_INT >= 33) {
    getParcelable(SmsRetriever.EXTRA_CONSENT_INTENT, Intent::class.java)
  } else {
    getParcelable(SmsRetriever.EXTRA_CONSENT_INTENT)
  }
