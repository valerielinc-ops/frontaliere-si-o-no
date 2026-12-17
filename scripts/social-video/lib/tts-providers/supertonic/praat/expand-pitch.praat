# Allarga l'escursione dell'intonazione di una voce: Manipulation (passo 0,01 s), tier di F0, ogni punto
# portato a mediana * (F0 / mediana) ^ fattore, risintesi PSOLA (overlap-add). Stessi parametri della regia approvata.
# Uso: praat --run --no-pref-files expand-pitch.praat <ingresso.wav> <uscita.wav> <fattore> <floor> <ceil>
form Allarga intonazione
  sentence input
  sentence output
  real factor 1.25
  real floor 70
  real ceil 450
endform

snd = Read from file: input$
man = To Manipulation: 0.01, floor, ceil
tier = Extract pitch tier
pts = Get number of points
if pts < 10
  # troppo poco sonoro per un'intonazione affidabile: audio invariato (come l'originale)
  selectObject: snd
  Save as 32-bit WAV file: output$
else
  values# = zero# (pts)
  for i from 1 to pts
    values# [i] = Get value at index: i
  endfor
  sorted# = sort# (values#)
  if pts mod 2 = 1
    med = sorted# [(pts + 1) / 2]
  else
    med = (sorted# [pts / 2] + sorted# [pts / 2 + 1]) / 2
  endif
  selectObject: tier
  Formula: "med * (self / med) ^ factor"
  selectObject: man, tier
  Replace pitch tier
  selectObject: man
  out = Get resynthesis (overlap-add)
  selectObject: out
  Save as 32-bit WAV file: output$
endif
