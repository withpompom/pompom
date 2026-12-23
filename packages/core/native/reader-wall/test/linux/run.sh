# Production reader wall on Linux (docs/picture-reader-plan.md, step 3 tests): copy linux/*.{c,h}, this folder, models.mjs from spike/reader-wall, the models and real-screen.png into $WALLDIR (default /tmp/wall) on the machine and run it. Every probe line must start "ok".
set -u
D=${WALLDIR:-/tmp/wall}; cd $D || exit 1
CF="-O2 -Wall -Wextra -Werror"
gcc $CF -o pompom-wall wall.c && gcc $CF -shared -fPIC -o pompom-wall-shim.so shim.c && gcc -O2 -o cprobe cprobe.c || exit 1
echo "--- built"; uname -mr
N=${NODE_DIR:-/opt/node}; test -x $N/bin/node || { echo "no node"; exit 1; }
mkdir -p deps && (cd deps && (test -d node_modules/onnxruntime-node || PATH=$N/bin:$PATH npm install --no-audit --no-fund onnxruntime-node@1.30.0 @napi-rs/canvas@1.1.0 >/dev/null 2>&1))
mkdir -p $D/ro && echo hello > $D/ro/a.txt
(python3 -m http.server 4747 --bind 127.0.0.1 >/dev/null 2>&1 &); sleep 1
BASE="--shim $D/pompom-wall-shim.so --ro /usr/lib --ro /lib --ro-if /lib64 --ro /etc/ld.so.cache --ro /dev/urandom --ro /dev/null --ro /proc/cpuinfo --ro /sys/devices/system/cpu/possible --ro /sys/devices/system/cpu/present --ro $D/pompom-wall-shim.so"
echo "--- native probe"; ./pompom-wall $BASE --ro $D/cprobe -- $D/cprobe 3</etc/hostname 2>&1 | cat > np.txt; echo "exit ${PIPESTATUS[0]}"; grep -c "^ok" np.txt; grep -v "^ok" np.txt
echo "--- node probe"; ./pompom-wall $BASE --ro $N/bin/node --ro $D/probe.mjs --ro $D/ro -- $N/bin/node $D/probe.mjs $D/ro 2>&1 | cat > nn.txt; echo "exit ${PIPESTATUS[0]}"; grep -c "^ok" nn.txt; grep -v "^ok" nn.txt
pkill -f "http.server 4747"
echo "--- bad args"; ./pompom-wall -- /bin/true; echo "exit $? (2)"; ./pompom-wall --shim rel.so -- /bin/true; echo "exit $? (2)"; ./pompom-wall --shim $D/pompom-wall-shim.so --ro rel -- /bin/true; echo "exit $? (2)"
echo "--- missing shim"; ./pompom-wall --shim $D/nope.so --ro /usr --ro /lib --ro-if /lib64 --ro /etc/ld.so.cache -- /usr/bin/env 2>&1 | grep -c POMPOM_WALL_FINAL; echo "(0: final not set, reader would refuse)"
echo "--- a missing path of the caller's"; ./pompom-wall $BASE --ro /nonexistent/jobs -- /usr/bin/true; echo "exit $? (126)"
M="$N/bin/node $D/models.mjs $D/models $D/real-screen.png $D/deps"
R="$BASE --ro $N/bin/node --ro $D/models.mjs --ro $D/models --ro $D/deps --ro $D/real-screen.png"
echo "--- outside"; $M 2>/dev/null | tail -1
echo "--- inside"; for i in 1 2; do ./pompom-wall $R -- $M 2>/dev/null | tail -1; done
for as in 2000000000 4000000000; do echo "--- --as $as"; ./pompom-wall $R --as $as -- $M 2>&1 | grep -v "W:onnx" | tail -1; done
(cd deps && (test -d node_modules/zxing-wasm || PATH=$N/bin:$PATH npm install --no-audit --no-fund zxing-wasm@3.1.6 >/dev/null 2>&1))
Q="--ro $N/bin/node --ro $D/qrprobe.mjs --ro $D/deps"
echo "--- WebAssembly under the address-space limit: with the flag"; ./pompom-wall $BASE $Q -- $N/bin/node --disable-wasm-trap-handler $D/qrprobe.mjs $D/deps 2>&1 | tail -2
echo "--- and without it (expected to fail)"; ./pompom-wall $BASE $Q -- $N/bin/node $D/qrprobe.mjs $D/deps 2>&1 | tail -1 | cut -c1-120
echo "--- --cpu 1"; ./pompom-wall $R --cpu 1 -- $M >/dev/null 2>&1; echo "exit $? (137 or 152 = SIGKILL/SIGXCPU)"
echo "--- scope 1G"; systemd-run --user --scope -q -p MemoryMax=1G -p MemorySwapMax=0 ./pompom-wall $R -- $M 2>/dev/null | tail -1
echo "--- scope 150M"; systemd-run --user --scope -q -p MemoryMax=150M -p MemorySwapMax=0 ./pompom-wall $R -- $M >/dev/null 2>&1; echo "exit $?"
