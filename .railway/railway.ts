// Applied with the Railway CLI (5.42.1+): `railway link`, then `railway config plan` and `railway config apply`.
// Railway does not read this file when it deploys. Generated *.up.railway.app domains can't be declared
// here, so generate one under Settings, Networking.
import { defineRailway, github, preserve, project, service, volume } from 'railway/iac';

export default defineRailway(() => {
  const data = volume('data');

  const app = service('musikquiz', {
    source: github('JakobSegerslatt/music-wrangler', { branch: 'master' }),
    build: { builder: 'DOCKERFILE', dockerfilePath: 'Dockerfile' },
    deploy: { restartPolicyType: 'ON_FAILURE', restartPolicyMaxRetries: 3 },
    volumeMounts: { '/data': data },
    env: {
      // Generated on the first apply and kept after that. Read it under Variables.
      MUSIKQUIZ_PASSWORD: { generator: '${{secret(16)}}' },
      SPOTIFY_CLIENT_ID: preserve(),
      SPOTIFY_CLIENT_SECRET: preserve(),
      SPOTIFY_REDIRECT_URI: 'https://${{RAILWAY_PUBLIC_DOMAIN}}/api/spotify/callback',
    },
  });

  return project('musikquiz', { resources: [data, app] });
});
