import fs from 'node:fs/promises';
const root='C:/Users/msi/.dsh/plugins/dsh-listen';
const change=async(file,fn)=>{const path=root+'/'+file;await fs.writeFile(path,fn(await fs.readFile(path,'utf8')))};
await change('lib/library.js',s=>s
.replace("const digest = value =>", "export const canonical = value => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value);\nconst digest = value =>")
.replace("const reports = [];", "const reports = [], seen = new Set();")
.replace("        const raw = await jsonFile(songFile.path);\n        const version = await fileHash(songFile.path);\n        const id = digest(resolve(dir)).slice(0,24);", "        const canonicalDir = await realpath(dir);\n        const id = digest(canonical(canonicalDir)).slice(0,24);\n        if (seen.has(id)) continue;\n        seen.add(id);\n        const raw = await jsonFile(songFile.path);\n        const metadataHash = await fileHash(songFile.path);")
.replace("const saved = catalog.songs?.[folder];\n        const bound = saved?.songSha256 === version ? saved : null;", "const saved = catalog.songs?.[id];\n        const bound = saved?.songSha256 === metadataHash && canonical(saved.dir || '') === canonical(canonicalDir) ? saved : null;")
.replace("const job = Array.isArray(jobs) ? jobs.find(j=>j.id===folder) : null;", "const job = canonical(root) === canonical(settings.songsDir || join(singing,'songs')) && Array.isArray(jobs) ? jobs.find(j=>j.id===folder) : null;")
.replace("if (source?.sha256 && await fileHash(a.path) !== source.sha256)", "const sha256 = await fileHash(a.path);\n          if (source?.sha256 && sha256 !== source.sha256)")
.replace("const key = `${id}:${kind}`;", "const key = `${id}:${kind}:${sha256}`;")
.replace("variants.push({key,kind,label,size:a.size,file:a.path,", "variants.push({key,kind,label,size:a.size,file:a.path,sha256,")
.replace("const lyricKey = lyric ? `${id}:lyrics` : null;", "const lyricHash = lyric ? await fileHash(lyric.path) : null;\n        const lyricKey = lyric ? `${id}:lyrics:${lyricHash}` : null;\n        const recipeHash = digest(JSON.stringify(recipe));\n        const version = digest(JSON.stringify({metadataHash,recipeHash,audio:variants.map(a=>[a.kind,a.sha256]),lyricHash}));")
.replace("variants.some(v=>r.input?.path===v.file)", "variants.some(v=>r.input?.path && canonical(r.input.path)===canonical(v.file))")
.replace("measurements:r.measurements || null, artifacts:[], stale:false", "measurements:r.measurements || null, interval:r.interval || null, dependencies:r.dependencies || [], artifacts:[], stale:false")
.replace("report.stale = !inputFile || (report.input.sha256 && await fileHash(inputFile.path)!==report.input.sha256);", "report.stale = !inputFile || !report.input.sha256 || await fileHash(inputFile.path)!==report.input.sha256;\n          for (const dep of report.dependencies) {\n            const d = await asset(dep.path);\n            if (!d || !dep.sha256 || await fileHash(d.path)!==dep.sha256) report.stale = true;\n          }")
.replace("version, dir, durationSec:", "version, metadataHash, dir:canonicalDir, durationSec:")
.replace("method:text(raw.lyricsFrom?.method)||'未记录',hit:finite(raw.lyricsFrom?.hit)", "sha256:lyricHash,method:text(raw.lyricsFrom?.method)||'未记录',hit:finite(raw.lyricsFrom?.hit),bindingVerified:false,origin:'当前目录内的 LRC；原始歌词来源未记录'")
.replace("label:text(job?.label)||'有演唱产物；训练状态未记录'", "label:text(job?.label)||(variants.some(v=>v.kind==='mix')?'有演唱产物；训练状态未记录':'训练状态未记录')")
.replace("voice:text(recipe.voice)||'嗓子未记录',model:text(raw.model)||'未记录'", "voice:text(recipe.voice)||'嗓子未记录',model:text(recipe.rvcModel)||text(raw.model)||'未记录',modelVersion:'模型路径为历史记录；训练时模型文件指纹未记录'")
.replace("j.version===version", "j.version===version && variants.some(v=>v.sha256===j.audioSha256)")
);
await change('lib/index.js',s=>s
.replace("return {ok:true,text:result.text+'\\n报告：'+join(dir,'report.json'),report:join(dir,'report.json'),artifacts:result.artifacts,measurements:result.measurements};", "return {ok:true,text:result.text+'\\n报告：'+join(dir,'report.json'),report:join(dir,'report.json'),artifacts:result.artifacts,measurements:result.measurements,stemDir:result.stemDir};")
.replace("const sec=await file(sections);await file(join(stemDir,'vocals.wav'));", "const sec=await file(sections);\n    const vocals=await file(join(stemDir,'vocals.wav'));\n    const dependencies=await Promise.all([sec,vocals].map(async path=>({path,sha256:await fileHash(path)})));")
.replace("if(r.code!==0||r.timedOut)throw new Error(errorText(r));\n      const dest=join(dir,'segments.txt');", "if(r.code!==0||r.timedOut)throw new Error(errorText(r));\n      for(const d of dependencies) if(await fileHash(d.path)!==d.sha256)throw new Error('分段量的歌词段落或人声在运行期间变化，请重跑。');\n      const dest=join(dir,'segments.txt');")
.replace("return {text:tail(r.out,8000),artifacts:await outputs([dest])};", "return {text:tail(r.out,8000),artifacts:await outputs([dest]),dependencies,notes:['同长度只排除明显时长错误；人声是否来自同一版本仍须核对。']};")
);
await change('lib/client.js',s=>s
.replace('j.at+" · 对应该记录版本"', 'j.at+" · 对应该音频版本"')
.replace('h("h3",null,"歌词"),', 'h("h3",null,"歌词"),\n        h(Field,{label:"来源",value:song.lyrics.origin}),\n        h("p",{className:"listen-meta"},"当前 LRC 与学习时歌词是否相同尚未核实；下列采用方式和命中来自历史学习记录。"),')
.replace('label:"本地对词命中"', 'label:"历史对词命中"')
.replace('h(Field,{label:"嗓子",value:song.training.voice}),h(Field,{label:"完成时间"', 'h(Field,{label:"嗓子",value:song.training.voice}),h(Field,{label:"模型",value:song.training.model}),h("p",{className:"listen-meta"},song.training.modelVersion),h(Field,{label:"完成时间"')
.replace('h("strong",null,r.kind+" · "+date(r.createdAt)),', 'h("strong",null,r.kind+" · "+date(r.createdAt)),\n          h("div",{className:"listen-path"},"分析文件："+r.input.path),\n          r.interval?h("p",{className:"listen-meta"},"原曲区间："+r.interval.start+"–"+(r.interval.end??"结尾")+" 秒；图表内部从 0 计时。"):null,')
);
await change('scripts/看听.py',s=>s
.replace('f.write("-"','f.write("-"')
.replace('rows = per_second_table(y, sr)', 'rows = per_second_table(y, sr)\n    origin = args.start or 0.0\n    for row in rows:\n        row["原曲秒"] = round(origin + row["秒"], 3)')
.replace('f.write(f"- 时长 {dur:.2f} 秒，采样率 {sr} Hz\\n")', 'f.write(f"- 原曲区间 {origin:.3f}–{origin+dur:.3f} 秒；图表从片段 0 秒起计，TSV 同时列原曲秒\\n")\n        f.write(f"- 时长 {dur:.2f} 秒，采样率 {sr} Hz\\n")')
);
console.log('fixed version binding, catalog identity, intervals and report dependencies');
