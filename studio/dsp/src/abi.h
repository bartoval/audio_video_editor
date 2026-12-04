// What the mixer and JavaScript share in memory (ADR 016): the command records, the queue, the
// status and the taps. JavaScript reads the layout from the module's exports and checks
// ABI_VERSION when it starts the mixer; a change here bumps it (src/lib/audio/mixer/module.js).
#pragma once

#include <stdint.h>

namespace mixer {

constexpr int32_t ABI_VERSION = 2;

constexpr int BLOCK = 128;
constexpr int MAX_VOICES = 1024;
constexpr int32_t MAX_CHANNELS = 8;  // a source's; more than two are down-mixed (Web Audio's rules)
constexpr int MAX_BANDS = 8;
constexpr int MAX_SECTIONS = MAX_BANDS * 4;  // a 48 dB cut is four filters
constexpr uint32_t QUEUE_RECORDS = 4096;
constexpr uint32_t VOICE_TAP_FRAMES = 1u << 13;
constexpr uint32_t MASTER_TAP_FRAMES = 1u << 15;
constexpr uint32_t MASTER_TAP_BLOCKS = MASTER_TAP_FRAMES / BLOCK;

// Record types. A group of records ends with COMMIT and applies at once; its frame (the
// COMMIT's) is the timeline frame to apply it at while playing, -1 for the next block
enum RecordType : uint32_t {
  COMMIT = 1,         // v0: the group's sequence number
  PLAN = 2,           // v0: address of staged records, v1: their count (applied in this group)
  EDGE = 3,           // v0: edge fade, seconds
  VOICE_SOURCE = 10,  // v0: address, v1: channels (1 to 8), v2: frames in memory, v3: ring frames (0: memory),
                      // v4: address of the ring's written count, v5: 1 when its audio is there
  VOICE_PLACE = 11,   // v0: timeline start s, v1: first frame in its audio, v2: frames it plays,
                      // v3: duration s (its fades), v4: 1 muted, v5: its place in the sum (clip-id rank)
  VOICE_MIX = 12,     // v0: gain, v1: pan
  VOICE_FADES = 13,   // v0: fade in s, v1: its curve, v2: fade out s, v3: its curve
  VOICE_EQ = 14,      // v0: bands that follow (VOICE_BAND records); 0: no EQ
  VOICE_BAND = 15,    // v0..v5: type, frequency, gain, q, slope, on
  VOICE_LISTEN = 16,  // v0: 1 to hear one band alone, v1: its frequency, v2: its q
  VOICE_REMOVE = 17,
  TAP = 18,           // index: the voice whose post-EQ signal goes to the voice tap, -1: none
  PLAY = 20,          // frame: timeline frame to play from, v0: frames to wait for its audio
  PAUSE = 21,         // frame: timeline frame to stand at
  AUDITION_PLAY = 22, // index: the voice, frame: frames into it
  AUDITION_STOP = 23
};

struct Record {
  uint32_t type;
  int32_t index;
  int64_t frame;
  double v[6];
};
static_assert(sizeof(Record) == 64, "a record is 64 bytes");

// Single producer (the main thread) and single consumer (the mixer): `written` counts records
// published, `read` records consumed; both only grow (modulo 2^32)
struct Queue {
  uint32_t written;
  uint32_t read;
  uint32_t reserved[14];
  Record records[QUEUE_RECORDS];
};

enum Transport : int32_t { STOPPED = 0, WAITING = 1, PLAYING = 2, STOPPING = 3 };
enum AuditionState : int32_t { IDLE = 0, AUDITIONING = 1, ENDED = 2 };

// Published after every block
struct Status {
  int64_t timeline_frame;  // the next block's timeline frame
  int64_t context_frame;   // the context frame the next block plays at
  int64_t audition_frame;  // frames into the auditioned voice
  int32_t transport;
  int32_t audition;
  int32_t applied;         // sequence of the last group applied
  int32_t silenced;        // voices silent in this play: their audio was not there
  int32_t underruns;       // ring frames read before they were written
  int32_t blocks;          // blocks processed
  int32_t sounding;        // timeline voices sounding or ringing
  int32_t reserved;
};

// What the main thread reads back: the tapped voice after its EQ, and the master; frames
// interleaved, counts only grow
struct Taps {
  uint32_t voice_written;
  int32_t voice;
  uint32_t master_written;
  uint32_t reserved;
  int64_t master_context[MASTER_TAP_BLOCKS];   // each block of the master ring: its context frame
  int64_t master_timeline[MASTER_TAP_BLOCKS];  // and its timeline frame, INT64_MIN while stopped
  float voice_ring[2 * VOICE_TAP_FRAMES];
  float master_ring[2 * MASTER_TAP_FRAMES];
};

}  // namespace mixer
