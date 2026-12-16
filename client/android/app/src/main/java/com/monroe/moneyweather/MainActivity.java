package com.monroe.moneyweather;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OtaUpdatePlugin.class);
        registerPlugin(CloudFilePlugin.class);
        registerPlugin(FeedbackEmailPlugin.class);
        super.onCreate(savedInstanceState);
    }
}