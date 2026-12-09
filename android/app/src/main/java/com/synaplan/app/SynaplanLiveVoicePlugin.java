package com.synaplan.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Marks this binary as able to run a live conversation inside the WebView.
 *
 * Audio stays on the relay WebSocket. Capacitor's WebChromeClient already
 * grants {@code RESOURCE_AUDIO_CAPTURE} when {@code RECORD_AUDIO} is declared.
 * A native audio graph is a later step, and only if loudspeaker echo
 * cancellation in the WebView measures too weak. Older binaries do not
 * contain this class, so the SPA keeps the live-conversation button hidden.
 *
 * {@code startCall} and {@code endCall} bracket a running conversation with
 * {@link LiveVoiceCallService}, so the microphone stays open when the app
 * leaves the screen. Neither one can fail a conversation: a refused service
 * resolves with {@code started: false}.
 *
 * From Android 13 on the notification of that service is hidden until the
 * person allows notifications. The first conversation asks for it once, after
 * the service is up. A refusal changes nothing else: the service still runs
 * and the system still shows its own microphone indicator.
 */
@CapacitorPlugin(
    name = "SynaplanLiveVoice",
    permissions = { @Permission(alias = SynaplanLiveVoicePlugin.NOTIFICATIONS, strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class SynaplanLiveVoicePlugin extends Plugin {

    static final String NOTIFICATIONS = "notifications";

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", true);
        call.resolve(result);
    }

    @PluginMethod
    public void startCall(PluginCall call) {
        boolean started = startService();
        if (started && shouldAskForNotifications()) {
            requestPermissionForAlias(NOTIFICATIONS, call, "notificationsAnswered");
            return;
        }
        resolveStarted(call, started);
    }

    /** Posts the notification again, now that the system may show it. */
    @PermissionCallback
    private void notificationsAnswered(PluginCall call) {
        resolveStarted(call, startService());
    }

    @PluginMethod
    public void endCall(PluginCall call) {
        stopService();
        call.resolve();
    }

    /** The page is gone, and the conversation with it. */
    @Override
    protected void handleOnDestroy() {
        stopService();
        super.handleOnDestroy();
    }

    private void resolveStarted(PluginCall call, boolean started) {
        JSObject result = new JSObject();
        result.put("started", started);
        call.resolve(result);
    }

    /** Only before the first answer: the system keeps a refusal, and so does the app. */
    private boolean shouldAskForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return false;
        }
        return getPermissionState(NOTIFICATIONS) == PermissionState.PROMPT;
    }

    private boolean startService() {
        Context context = getContext();
        // A microphone service without the permission is refused by the system.
        // The page asks for the permission itself, before the conversation is up.
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return false;
        }
        try {
            ContextCompat.startForegroundService(context, new Intent(context, LiveVoiceCallService.class));
            return true;
        } catch (RuntimeException e) {
            return false;
        }
    }

    private void stopService() {
        try {
            Context context = getContext();
            context.stopService(new Intent(context, LiveVoiceCallService.class));
        } catch (RuntimeException e) {
            // Nothing was running.
        }
    }
}
