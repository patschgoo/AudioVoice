package io.github.patschgoo.audiovoice;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(PhonePlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Back leaves the app without closing it, so an unsaved recording is still there on return.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                PhonePlugin phone = (PhonePlugin) getBridge().getPlugin("Phone").getInstance();
                if (!phone.leaveFullScreen()) moveTaskToBack(true);
            }
        });
    }
}
