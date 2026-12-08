package expo.modules.scientsmscodes

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ResolveInfo
import android.os.Looper
import com.google.android.gms.auth.api.phone.SmsRetriever
import com.google.android.gms.common.api.CommonStatusCodes
import com.google.android.gms.common.api.Status
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [24, 36], manifest = Config.NONE)
class SmsConsentSessionTest {
  private val context = RuntimeEnvironment.getApplication()
  private val outcomes = mutableListOf<Pair<String, String?>>()
  private val shown = mutableListOf<Intent>()
  private val closed = mutableListOf<Int>()
  private var launchFails = false

  // Play services holds this permission when it sends; the test stands in for it.
  init {
    shadowOf(context).grantPermissions(SmsRetriever.SEND_PERMISSION)
  }

  private fun session(
    startFails: Boolean = false,
    foreground: Boolean = true,
    requestCode: Int = REQUEST,
    outcomes: MutableList<Pair<String, String?>> = this.outcomes
  ) = SmsConsentSession(
    context,
    requestCode = requestCode,
    startConsent = { onFailure -> if (startFails) onFailure() },
    launch = { prompt, _ ->
      if (launchFails) error("Play services' prompt expired")
      shown += prompt
      true
    },
    close = { closed += it },
    done = { outcome, text -> outcomes += outcome to text },
    foreground = foreground
  ).also { it.start() }

  private fun prompt(packageName: String): Intent {
    val intent = Intent("com.google.android.gms.auth.api.phone.CONSENT").setComponent(
      ComponentName(packageName, "Consent")
    )
    val info = ResolveInfo().apply {
      activityInfo = ActivityInfo().apply {
        this.packageName = packageName
        name = "Consent"
      }
    }
    shadowOf(context.packageManager).addResolveInfoForIntent(intent, info)
    return intent
  }

  private fun deliver(status: Int, consent: Intent? = null) {
    val intent = Intent(SmsRetriever.SMS_RETRIEVED_ACTION)
      .putExtra(SmsRetriever.EXTRA_STATUS, Status(status))
    if (consent != null) intent.putExtra(SmsRetriever.EXTRA_CONSENT_INTENT, consent)
    context.sendBroadcast(intent)
    shadowOf(Looper.getMainLooper()).idle()
  }

  private fun allowed(text: String) =
    Intent().putExtra(SmsRetriever.EXTRA_SMS_MESSAGE, text)

  @Test
  fun hands_over_the_text_the_person_allows_once() {
    val session = session()
    val consent = prompt(SmsConsentSession.PLAY_SERVICES)
    deliver(CommonStatusCodes.SUCCESS, consent)
    assertEquals(listOf(consent), shown)

    session.activityResult(REQUEST, Activity.RESULT_OK, allowed("Your Example code is 482913"))
    session.activityResult(REQUEST, Activity.RESULT_OK, allowed("Your Example code is 111111"))

    assertEquals(listOf("read" to "Your Example code is 482913"), outcomes)
    // The listen is over: a later text reaches nothing.
    deliver(CommonStatusCodes.SUCCESS, consent)
    assertEquals(1, shown.size)
  }

  @Test
  fun a_declined_prompt_gives_no_text() {
    val session = session()
    deliver(CommonStatusCodes.SUCCESS, prompt(SmsConsentSession.PLAY_SERVICES))
    session.activityResult(REQUEST, Activity.RESULT_CANCELED, allowed("Your code is 482913"))
    assertEquals(listOf<Pair<String, String?>>("declined" to null), outcomes)
  }

  @Test
  fun ends_when_play_services_stops_listening() {
    session()
    deliver(CommonStatusCodes.TIMEOUT)
    assertEquals(listOf<Pair<String, String?>>("timeout" to null), outcomes)
  }

  @Test
  fun starts_only_play_services_own_prompt() {
    session()
    deliver(CommonStatusCodes.SUCCESS, prompt("com.example.other"))
    assertTrue(shown.isEmpty())
    assertEquals(listOf<Pair<String, String?>>("unavailable" to null), outcomes)
  }

  @Test
  fun asks_when_the_app_is_back_if_the_text_came_in_the_background() {
    val session = session()
    session.enteredBackground()
    val consent = prompt(SmsConsentSession.PLAY_SERVICES)
    deliver(CommonStatusCodes.SUCCESS, consent)
    assertTrue(shown.isEmpty())

    session.enteredForeground()
    session.enteredBackground()
    session.enteredForeground()
    assertEquals(listOf(consent), shown)
    assertTrue(outcomes.isEmpty())
  }

  @Test
  fun a_listen_started_in_the_background_waits_for_the_app() {
    val session = session(foreground = false)
    deliver(CommonStatusCodes.SUCCESS, prompt(SmsConsentSession.PLAY_SERVICES))
    assertTrue(shown.isEmpty())
    session.enteredForeground()
    assertEquals(1, shown.size)
  }

  @Test
  fun ends_the_listen_when_the_kept_prompt_no_longer_starts() {
    val session = session()
    session.enteredBackground()
    deliver(CommonStatusCodes.SUCCESS, prompt(SmsConsentSession.PLAY_SERVICES))
    launchFails = true
    session.enteredForeground()
    assertEquals(listOf<Pair<String, String?>>("unavailable" to null), outcomes)
  }

  @Test
  fun a_prompt_left_from_an_ended_listen_answers_nothing() {
    val first = session(requestCode = REQUEST)
    deliver(CommonStatusCodes.SUCCESS, prompt(SmsConsentSession.PLAY_SERVICES))
    first.finish("stopped")
    // The ended listen's prompt is closed, so it cannot be answered later.
    assertEquals(listOf(REQUEST), closed)

    val secondOutcomes = mutableListOf<Pair<String, String?>>()
    val second = session(requestCode = REQUEST + 1, outcomes = secondOutcomes)
    second.activityResult(REQUEST, Activity.RESULT_OK, allowed("Your Other code is 482913"))
    assertTrue(secondOutcomes.isEmpty())

    // Its own prompt still answers it.
    deliver(CommonStatusCodes.SUCCESS, prompt(SmsConsentSession.PLAY_SERVICES))
    second.activityResult(REQUEST + 1, Activity.RESULT_OK, allowed("Your Example code is 551234"))
    assertEquals(listOf("read" to "Your Example code is 551234"), secondOutcomes)
    assertEquals(listOf(REQUEST), closed)
  }

  @Test
  fun a_listen_without_a_prompt_on_screen_closes_nothing() {
    session().finish("stopped")
    assertTrue(closed.isEmpty())
  }

  @Test
  fun reports_a_phone_without_play_services() {
    session(startFails = true)
    assertEquals(listOf<Pair<String, String?>>("unavailable" to null), outcomes)
  }

  private companion object {
    const val REQUEST = 0x5C00
  }
}
