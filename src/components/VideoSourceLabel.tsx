import {SoundData} from './SoundData.tsx';

function VideoSourceLabel(props: {
  soundData: SoundData;
}) {
  const {sourceDate, sourceName, sourceUrl} = props.soundData;
  return <a href={sourceUrl} target="_blank">{sourceDate} {sourceName}</a>;
}

export default VideoSourceLabel;
