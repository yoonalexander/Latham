$ErrorActionPreference = 'Stop'
# Synthesizes the base English speech for the Phase 11 local speech benchmark.
#
# This is synthetic en-US speech from the two installed Windows SAPI voices. It
# is *not* physical-microphone evidence: it measures engine accuracy and
# latency on a reproducible corpus, and the owner procedure in
# docs/evaluation.md covers the microphone run. Two voices are used so a single
# speaker's timbre cannot flatter a model.
#
# Output: .test-artifacts/speech-benchmark/base/<id>.wav (16 kHz mono PCM16)
#         .test-artifacts/speech-benchmark/base/manifest.json
Add-Type -AssemblyName System.Speech

$root = Join-Path (Get-Location) '.test-artifacts\speech-benchmark'
$base = Join-Path $root 'base'
New-Item -ItemType Directory -Force -Path $base | Out-Null
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)

# Commands: closed vocabulary with a stable intent id. Confusable pairs are
# deliberate: `scroll down` / `scroll down twice`, `open calculator` /
# `open calendar`, `stop` / `cancel that`, `Latham` / `Ludwig`.
$commands = @(
    @{ id = 'search_piano'; text = 'Search piano music' },
    @{ id = 'search_ludwig'; text = 'Search Ludwig' },
    @{ id = 'search_latham'; text = 'Search Latham' },
    @{ id = 'focus_search'; text = 'Focus search' },
    @{ id = 'scroll_down'; text = 'Scroll down' },
    @{ id = 'scroll_up'; text = 'Scroll up' },
    @{ id = 'scroll_down_twice'; text = 'Scroll down twice' },
    @{ id = 'stop'; text = 'Stop' },
    @{ id = 'cancel_that'; text = 'Cancel that' },
    @{ id = 'open_notepad'; text = 'Open Notepad' },
    @{ id = 'open_calculator'; text = 'Open calculator' },
    @{ id = 'open_calendar'; text = 'Open calendar' },
    @{ id = 'start_dictation'; text = 'Start dictation' },
    @{ id = 'stop_dictation'; text = 'Stop dictation' },
    @{ id = 'click_recent'; text = 'Click Recent' },
    @{ id = 'filter_on'; text = 'Filter on' },
    @{ id = 'filter_off'; text = 'Filter off' },
    @{ id = 'type_draft'; text = 'Type meeting notes' },
    @{ id = 'correct_to_piano'; text = 'Correct that to piano music' },
    @{ id = 'write_subject'; text = 'Write Subject: quarterly plan' }
)

# Dictation: no intent, scored as word error rate only.
$dictation = @(
    @{ id = 'dictation_due_date'; text = 'The quarterly report is due on the twenty first of March.' },
    @{ id = 'dictation_entrance'; text = 'Meet me at the north entrance at half past six.' },
    @{ id = 'dictation_invoice'; text = 'Please send the invoice to Zachary Canmore by Friday.' },
    @{ id = 'dictation_rehearsal'; text = 'The orchestra rehearses every Tuesday evening in the main hall.' }
)

# Proper names: the vocabulary a general model cannot have been tuned for.
$names = @(
    @{ id = 'name_latham'; text = 'Latham' },
    @{ id = 'name_ludwig'; text = 'Ludwig' },
    @{ id = 'name_canmore'; text = 'Canmore' },
    @{ id = 'name_zachary'; text = 'Zachary' }
)

$entries = @()
$voices = @('Microsoft Zira Desktop', 'Microsoft David Desktop')

function Add-Entry {
    param($item, $kind, $voiceName, $voiceSlug)
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    try {
        $synth.SelectVoice($voiceName)
    } catch {
        throw "Required SAPI voice '$voiceName' is not installed: $($_.Exception.Message)"
    }
    $synth.Rate = 0
    $synth.Volume = 100
    $file = "$($item.id)-$voiceSlug.wav"
    $synth.SetOutputToWaveFile((Join-Path $base $file), $format)
    $synth.Speak($item.text)
    $synth.SetOutputToNull()
    $synth.Dispose()
    return @{
        id = "$($item.id)-$voiceSlug"
        intent = if ($kind -eq 'command') { $item.id } else { $null }
        kind = $kind
        reference = $item.text
        voice = $voiceName
        file = $file
    }
}

foreach ($item in $commands) {
    $entries += Add-Entry -item $item -kind 'command' -voiceName $voices[0] -voiceSlug 'zira'
    $entries += Add-Entry -item $item -kind 'command' -voiceName $voices[1] -voiceSlug 'david'
}
foreach ($item in $dictation) {
    $entries += Add-Entry -item $item -kind 'dictation' -voiceName $voices[0] -voiceSlug 'zira'
    $entries += Add-Entry -item $item -kind 'dictation' -voiceName $voices[1] -voiceSlug 'david'
}
foreach ($item in $names) {
    $entries += Add-Entry -item $item -kind 'name' -voiceName $voices[0] -voiceSlug 'zira'
    $entries += Add-Entry -item $item -kind 'name' -voiceName $voices[1] -voiceSlug 'david'
}

$manifest = @{
    source = 'Windows System.Speech synthetic clean en-US speech; benchmark corpus, not microphone acceptance'
    sampleRate = 16000
    channels = 1
    bitsPerSample = 16
    voices = $voices
    entries = $entries
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $base 'manifest.json') -Encoding UTF8
Write-Output "Generated $($entries.Count) base speech clips in $base"
