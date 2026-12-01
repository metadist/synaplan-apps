package com.synaplan.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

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
 */
@CapacitorPlugin(name = "SynaplanLiveVoice")
public class SynaplanLiveVoicePlugin extends Plugin {

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", true);
        call.resolve(result);
    }

    @PluginMethod
    public void startCall(PluginCall call) {
        JSObject result = new JSObject();
        result.put("started", startService());
        call.resolve(result);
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
