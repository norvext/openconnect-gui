// hidemy.name maskUDP transport for an authenticated OpenVPN client.
// Only the outer UDP framing lives here. Mihomo handles OpenVPN and certificate verification.
#include <arpa/inet.h>
#include <net/if.h>
#include <openssl/evp.h>
#include <openssl/sha.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

enum { MAX_PACKET = 1472, PADDING = 32 };

struct direction {
    unsigned char key[32];
    unsigned char marker;
    uint32_t seed;
    EVP_CIPHER_CTX *ctx;
};

static int init(struct direction *d) {
    unsigned char digest[SHA256_DIGEST_LENGTH];
    if (fread(d->key, 1, sizeof d->key, stdin) != sizeof d->key ||
        !SHA256(d->key, sizeof d->key, digest)) return 0;
    d->marker = digest[0];
    memcpy(&d->seed, digest + 1, 4);
    d->ctx = EVP_CIPHER_CTX_new();
    return d->ctx != NULL;
}

static int data_packet(unsigned char first) {
    int opcode = (first & 0x7f) >> 3;
    return opcode == 6 || opcode == 9;
}

// XTS covers just the header of long data packets. The last 16 bytes supply the tweak.
static int crypt_frame(struct direction *d, unsigned char *p, int n, int send) {
    unsigned char out[MAX_PACKET + EVP_MAX_BLOCK_LENGTH];
    int size = n - 16;
    if (n >= 48 && (!send || data_packet(p[0]))) size = 16;
    for (;;) {
        int written, tail;
        if (!EVP_CipherInit_ex(d->ctx, EVP_aes_128_xts(), NULL, d->key, p + n - 16, send) ||
            !EVP_CipherUpdate(d->ctx, out, &written, p, size) ||
            !EVP_CipherFinal_ex(d->ctx, out + written, &tail) || written + tail != size) return 0;
        if (send || size == n - 16 || data_packet(out[0])) break;
        size = n - 16;
    }
    memcpy(p, out, size);
    return 1;
}

// The two maskUDP passes use little-endian words anchored at opposite ends.
static void mix32(unsigned char *p, int n, uint32_t seed, int send) {
    for (int i = n - 4; i >= 4; i -= 4) {
        uint32_t word, mixed;
        memcpy(&word, p + i, 4);
        mixed = word ^ seed;
        memcpy(p + i, &mixed, 4);
        seed = (send ? mixed : word) * UINT32_C(0xcc9e2d51);
    }
}

static void mix64(unsigned char *p, int n, int send) {
    uint64_t prev;
    memcpy(&prev, p, 8);
    for (int i = 8; i < n; i += 8) {
        int bytes = n - i < 8 ? n - i : 8;
        uint64_t word = 0;
        memcpy(&word, p + i, bytes);
        uint64_t mixed = word ^ (prev * UINT64_C(0x87c37b91114253d5));
        memcpy(p + i, &mixed, bytes);
        prev = send ? mixed : word;
    }
}

static int wrap(struct direction *d, unsigned char *p, int n) {
    if (n < 1 || n > MAX_PACKET || (p[0] & 0x80)) return 0;
    int max = MAX_PACKET - n < PADDING ? MAX_PACKET - n : PADDING;
    int min = data_packet(p[0]) ? 0 : 17;
    if (n + min < 32) min = 32 - n;
    int pad = min < max ? min + arc4random_uniform(max - min + 1) : max;
    if (pad == 1) pad = max > 1 ? 2 : 0;
    if (pad) {
        unsigned char marker = d->marker ^ ((n + pad) % 255);
        arc4random_buf(p + n + 1, pad - 1);
        // Only the full padding suffix may match the marker.
        for (int i = n + pad - 1; i > n; --i) {
            if (p[i] == marker) p[i]++;
            marker ^= p[i];
        }
        p[n] = marker;
        p[0] |= 0x80;
        n += pad;
    }
    mix32(p, n, d->seed, 1);
    if (!crypt_frame(d, p, n, 1)) return 0;
    mix64(p, n, 1);
    return n;
}

static int unwrap(struct direction *d, unsigned char *p, int n) {
    if (n < 32 || n > MAX_PACKET) return 0;
    mix64(p, n, 0);
    if (!crypt_frame(d, p, n, 0)) return 0;
    mix32(p, n, d->seed, 0);
    if (!(p[0] & 0x80)) return n;
    p[0] &= 0x7f;
    unsigned char marker = d->marker ^ (n % 255);
    for (int i = n - 1; i > 0; --i) {
        marker ^= p[i];
        if (!marker) return i;
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 4) return 1;
    char *end;
    long port = strtol(argv[2], &end, 10);
    unsigned int index = if_nametoindex(argv[3]);
    struct sockaddr_in server = { .sin_family = AF_INET };
    if (*end || port < 1 || port > 65535 || !index ||
        inet_pton(AF_INET, argv[1], &server.sin_addr) != 1) return 1;
    server.sin_port = htons(port);
    struct direction tx, rx;
    if (!init(&tx) || !init(&rx)) return 1;

    int remote = socket(AF_INET, SOCK_DGRAM, 0);
    int local = socket(AF_INET, SOCK_DGRAM, 0);
    struct sockaddr_in peer = { .sin_family = AF_INET, .sin_addr.s_addr = htonl(INADDR_LOOPBACK) };
    socklen_t len = sizeof peer;
    if (setsockopt(remote, IPPROTO_IP, IP_BOUND_IF, &index, sizeof index) ||
        connect(remote, (struct sockaddr *)&server, sizeof server) ||
        bind(local, (struct sockaddr *)&peer, len) ||
        getsockname(local, (struct sockaddr *)&peer, &len)) return 1;
    printf("%u\n", ntohs(peer.sin_port));
    fflush(stdout);
    peer.sin_port = 0;

    // EOF on the GUI pipe ends the relay even if Electron crashes.
    struct pollfd fds[] = {{STDIN_FILENO, POLLIN, 0}, {local, POLLIN, 0}, {remote, POLLIN, 0}};
    unsigned char packet[MAX_PACKET + 1];
    while (poll(fds, 3, -1) > 0 && !fds[0].revents) {
        if (fds[1].revents) {
            struct sockaddr_in from;
            int n = (int)recvfrom(local, packet, sizeof packet, 0, (struct sockaddr *)&from, &len);
            if (n < 0) return 1;
            if (!n || from.sin_addr.s_addr != htonl(INADDR_LOOPBACK)) continue;
            // A reconnect opens a new socket and starts with a client hard reset.
            if (from.sin_port != peer.sin_port && (packet[0] >> 3) != 7) continue;
            n = wrap(&tx, packet, n);
            if (!n) continue;
            peer = from;
            if (send(remote, packet, n, 0) < 0) return 1;
        }
        if (fds[2].revents) {
            int n = (int)recv(remote, packet, sizeof packet, 0);
            if (n < 0) return 1;
            n = unwrap(&rx, packet, n);
            if (n && peer.sin_port && sendto(local, packet, n, 0, (struct sockaddr *)&peer, len) < 0) return 1;
        }
    }
    EVP_CIPHER_CTX_free(tx.ctx);
    EVP_CIPHER_CTX_free(rx.ctx);
    return 0;
}
