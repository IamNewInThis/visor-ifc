import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'cl.interhaus.visorifc',
  appName: 'Visor IFC',
  webDir: 'dist',
  server: {
    // Usar http://localhost en etapa LAN para evitar bloqueo mixed-content al conectar a http://<IP-LAN>:3001.
    // http://localhost sigue siendo secure context en Android WebView (WASM, Workers, IndexedDB, Camera).
    androidScheme: 'http',
    cleartext: true,
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#142630',
  },
};

export default config;
