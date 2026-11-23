# Deploy

This directory holds no configuration. The site is deployed by `slopfactory`, which owns every
deployment to the host:

```bash
# from the slopfactory checkout
./deploy/scripts/deploy-timetobrown.sh --apply
```

- Hosting request and record: [`../docs/HOSTING.md`](../docs/HOSTING.md)
- Final deployment plan: `slopfactory/docs/20-timetobrown-deployment.md`
- Executable config: `slopfactory/deploy/projects/timetobrown/`

The former `deploy.sh` (rsync to a dedicated host's `/var/www`) and `deploy/nginx/timetobrown.conf`
(host-nginx vhost) were removed on 2026-11-23: they targeted a host that was never built, and a
project repo shipping config to the host is what `slopfactory/docs/19` forbids.
