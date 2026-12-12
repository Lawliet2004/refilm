import * as Dialog from "@radix-ui/react-dialog";
import { Cpu, HardDrive, RefreshCw, Volume2, X } from "lucide-react";
import React, { useEffect, useState } from "react";
import { useStudioStore } from "../../store/useStudioStore";
import { Button } from "../ui/Button";
export const HardwareDriversModal: React.FC = () => {
  const open = useStudioStore((s) => s.hardwareModalOpen);
  const setOpen = useStudioStore((s) => s.setHardwareModalOpen);
  const report = useStudioStore((s) => s.hardwareDrivers);
  const refreshHardwareDrivers = useStudioStore((s) => s.refreshHardwareDrivers);
  const applyGpuDriver = useStudioStore((s) => s.applyGpuDriver);
  const applyAudioDriver = useStudioStore((s) => s.applyAudioDriver);

  const [selectedGpu, setSelectedGpu] = useState<string>("");
  const [selectedHwDec, setSelectedHwDec] = useState<string>("auto");
  const [selectedAudioDev, setSelectedAudioDev] = useState<string>("");
  const [selectedSr, setSelectedSr] = useState<number>(48000);
  const [selectedBuf, setSelectedBuf] = useState<number>(0);

  useEffect(() => {
    if (!report) return;
    setSelectedGpu(report.active_gpu_name ?? report.gpus[0]?.name ?? "");
    setSelectedHwDec(report.active_hw_decoder || "auto");
    setSelectedAudioDev(report.active_audio_device ?? "");
    setSelectedSr(report.active_audio_sample_rate || 48000);
    setSelectedBuf(report.active_audio_buffer_frames || 0);
  }, [report]);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="rf-dialog-overlay" />
        <Dialog.Content className="rf-modal rf-modal--wide">
          <div className="rf-modal-head">
            <div className="rf-modal-title-group">
              <Cpu size={16} strokeWidth={1.6} className="rf-accent-icon" />
              <Dialog.Title className="rf-modal-title">Hardware Drivers &amp; Shotcut Toolchain</Dialog.Title>
            </div>
            <div className="rf-toolbar-group">
              <Button variant="ghost" size="xs" onClick={() => refreshHardwareDrivers()}>
                <RefreshCw size={12} /> Rescan
              </Button>
              <Dialog.Close className="rf-icon-btn rf-icon-btn--ghost rf-icon-btn--xs" aria-label="Close">
                <X size={15} />
              </Dialog.Close>
            </div>
          </div>

          <div className="rf-modal-body">
            {!report ? (
              <div className="rf-muted-text">
                Probing GPU adapters, NVENC/VAAPI encoders, PipeWire/ALSA devices, and Shotcut MLT...
              </div>
            ) : (
              <>
                {/* Graphics Driver & Hardware Video Decode */}
                <div className="rf-field-block">
                  <div className="rf-field-head">
                    <label className="rf-field-label">
                      <Cpu size={12} /> Graphics Compositor Driver (wgpu / Vulkan)
                    </label>
                    <span className="rf-status-pill is-ok">
                      {report.active_gpu_name ? "GPU Active" : "Software"}
                    </span>
                  </div>
                  <div className="rf-driver-grid">
                    <div className="rf-driver-field">
                      <span className="rf-muted-text">GPU Adapter</span>
                      <select
                        className="rf-select"
                        value={selectedGpu}
                        onChange={(e) => setSelectedGpu(e.target.value)}
                      >
                        {report.gpus.map((g) => (
                          <option key={`${g.index}-${g.name}`} value={g.name}>
                            {g.name} ({g.backend} · {g.device_type})
                          </option>
                        ))}
                        <option value="software">CPU Software Compositor (Fallback)</option>
                      </select>
                    </div>
                    <div className="rf-driver-field">
                      <span className="rf-muted-text">Hardware Video Decode</span>
                      <select
                        className="rf-select"
                        value={selectedHwDec}
                        onChange={(e) => setSelectedHwDec(e.target.value)}
                      >
                        <option value="auto">Auto (Optimal NV12 Pipe)</option>
                        {report.hw_decoders.includes("cuda") && (
                          <option value="cuda">NVIDIA CUDA / NVDEC</option>
                        )}
                        {report.hw_decoders.includes("vaapi") && (
                          <option value="vaapi">AMD / Intel VAAPI</option>
                        )}
                        {report.hw_decoders.includes("vulkan") && (
                          <option value="vulkan">Vulkan Video</option>
                        )}
                        <option value="software">CPU Multi-Threaded Decode</option>
                      </select>
                    </div>
                  </div>
                  <div className="rf-driver-actions">
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => applyGpuDriver(selectedGpu || null, selectedHwDec)}
                    >
                      Apply Graphics Driver
                    </Button>
                  </div>
                </div>

                {/* Audio Driver & Latency */}
                <div className="rf-field-block">
                  <div className="rf-field-head">
                    <label className="rf-field-label">
                      <Volume2 size={12} /> Audio Output Driver (cpal · PipeWire / ALSA / JACK)
                    </label>
                    <span className="rf-mono-val">
                      {report.active_audio_sample_rate} Hz · {report.active_audio_buffer_frames || "Auto"} smp
                    </span>
                  </div>
                  <div className="rf-driver-grid rf-driver-grid--3">
                    <div className="rf-driver-field">
                      <span className="rf-muted-text">Output Device</span>
                      <select
                        className="rf-select"
                        value={selectedAudioDev}
                        onChange={(e) => setSelectedAudioDev(e.target.value)}
                      >
                        <option value="">System Default Sink</option>
                        {report.audio_devices.map((d, i) => (
                          <option key={`${d.host}-${d.name}-${i}`} value={d.name}>
                            [{d.host}] {d.name} {d.is_default ? "(Default)" : ""}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="rf-driver-field">
                      <span className="rf-muted-text">Sample Rate</span>
                      <select
                        className="rf-select"
                        value={selectedSr}
                        onChange={(e) => setSelectedSr(Number(e.target.value))}
                      >
                        <option value={44100}>44,100 Hz</option>
                        <option value={48000}>48,000 Hz (Broadcast)</option>
                        <option value={96000}>96,000 Hz (Studio)</option>
                      </select>
                    </div>
                    <div className="rf-driver-field">
                      <span className="rf-muted-text">Buffer Latency</span>
                      <select
                        className="rf-select"
                        value={selectedBuf}
                        onChange={(e) => setSelectedBuf(Number(e.target.value))}
                      >
                        <option value={0}>Auto (PipeWire Default)</option>
                        <option value={128}>128 samples (~2.7 ms)</option>
                        <option value={256}>256 samples (~5.3 ms)</option>
                        <option value={512}>512 samples (~10.7 ms)</option>
                        <option value={1024}>1024 samples (~21.3 ms)</option>
                      </select>
                    </div>
                  </div>
                  <div className="rf-driver-actions">
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => applyAudioDriver(selectedAudioDev || null, selectedSr, selectedBuf)}
                    >
                      Apply Audio Driver
                    </Button>
                  </div>
                </div>

                {/* Verified Hardware Encoders & Shotcut Toolchain */}
                <div className="rf-field-block">
                  <div className="rf-field-head">
                    <label className="rf-field-label">
                      <HardDrive size={12} /> Shotcut Media Engine &amp; Verified Encoders
                    </label>
                    <span className={`rf-status-pill ${report.toolchain.uses_shotcut_bundle ? "is-ok" : ""}`}>
                      {report.toolchain.uses_shotcut_bundle ? "Shotcut Bundle Linked" : "System FFmpeg"}
                    </span>
                  </div>
                  <div className="rf-toolchain-summary">
                    <div className="rf-tc-row">
                      <span className="rf-muted-text">FFmpeg</span>
                      <code className="rf-mono-val">{report.toolchain.ffmpeg_version}</code>
                    </div>
                    <div className="rf-tc-row">
                      <span className="rf-muted-text">MLT Engine</span>
                      <code className="rf-mono-val">{report.toolchain.melt_version ?? "Not detected"}</code>
                    </div>
                    <div className="rf-tc-row">
                      <span className="rf-muted-text">Whisper AI</span>
                      <code className="rf-mono-val">
                        {report.toolchain.whisper_cli_path
                          ? `whisper-cli ready (${report.toolchain.whisper_models.length} model(s))`
                          : "Not detected"}
                      </code>
                    </div>
                  </div>
                  <div className="rf-encoder-badges">
                    {report.encoders
                      .filter((e) => e.available)
                      .map((enc) => (
                        <span
                          key={enc.id}
                          className={`rf-enc-pill ${enc.verified && enc.hardware ? "is-hw" : enc.verified ? "is-sw" : "is-unverified"}`}
                          title={`${enc.label} (${enc.verified ? "Verified Live" : "Unavailable on current driver"})`}
                        >
                          {enc.hardware ? "GPU " : ""}
                          {enc.id}
                          {enc.verified ? " ✓" : " ✕"}
                        </span>
                      ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
